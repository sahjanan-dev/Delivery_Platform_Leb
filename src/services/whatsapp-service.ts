import { ClientRepository } from "@/repository/client-repository";
import { WaMessageRepository, type QueuedMessage } from "@/repository/waMessage-repository";
import { ConversationRepository, type ConversationSummary } from "@/repository/conversation-repository";
import { OrderRepository } from "@/repository/order-repository";
// orderForm-service imports this file too. That is fine: each uses the other only inside its functions.
import { LINK_HOURS, OrderFormService } from "@/services/orderForm-service";
import { textsFor, type BotTexts } from "@/services/bot-texts";
import { detectLanguage } from "@/lib/detect-language";
import { sendButtons, sendLinkButton, sendText, type ReplyButton, type SentMessage } from "@/lib/whatsapp";
import type { Prisma } from "@/app/generated/prisma/client";
import type { Language, ServiceType } from "@/app/generated/prisma/enums";
import type { ClientSummary } from "@/types/client-type";
import type { OrderFormQuote } from "@/types/orderForm-type";
import type { OrderWithNames } from "@/types/order-type";
import { webhookPayload, type WaInboundMessage } from "@/types/whatsapp-type";

// What happens when a client writes to us on WhatsApp:
//   1. saveWebhook: save the message in wa_messages (a wamid seen before = Meta sent it again -> nothing changes)
//   2. inbox-service.ts takes it from there, and tries again when something below fails
//   3. handleSaved: find the client by wa_id, or create them on their first message
//   4. a text in another language than before -> remember it, and answer in it
//   5. answer (and save our reply), unless our staff is talking to the client

// Clients we must not answer automatically.
const SILENT_STATUSES = new Set<ClientSummary["status"]>(["blocked","inactive","do_not_deliver"]);

// Messages that need no answer: a reaction is only an emoji put on (or removed from) another message.
const SILENT_TYPES = new Set(["reaction"]);

// What the bot can't read: our staff must look at it, so the client is handed over to them.
const STAFF_TYPES = new Set(["audio", "image", "video", "document"]);

// How long the bot stays silent after the client was handed over to our staff.
const HUMAN_HOURS = 12;

// The ids come back in the webhook when a button is tapped. We act on the id and never on the title,
// so the titles can be changed or translated freely (they are in bot-texts.ts).
const BUTTON = {
  sendPackage: "send_package",
  buyBring: "buy_bring",
  talkToUs: "talk_to_us",
  confirmOrder: "confirm_order:", // + the order id and the price shown, e.g. "confirm_order:152:3.00"
  declineOrder: "decline_order:", // + the order id, e.g. "decline_order:152"
} as const;

const talkToUs = (t: BotTexts): ReplyButton => ({ id: BUTTON.talkToUs, title: t.talkToUs });

const menuButtons = (t: BotTexts): ReplyButton[] => [
  { id: BUTTON.sendPackage, title: t.sendPackage },
  { id: BUTTON.buyBring, title: t.buyBring },
  talkToUs(t),
];

// Every message we send goes through here: saved as "pending" first, then sent, then marked "sent".
// So a message is never sent without a row, and a reply already saved is never sent a second time.
// Returns false when it was not sent because the inbound message already has its reply (a second try).
// If it can't be saved, nothing is sent and the error is thrown.
// If WhatsApp refuses it, the row is marked "failed" and the error is thrown: the next try sends it again.
// If marking it "sent" fails, the client did get it: only logged, and the row stays "pending" so it is never resent.
type Outgoing = { waId: string; type: string; intended: Prisma.InputJsonValue; replyToId?: number; orderId?: number };

async function sendSaved(out: Outgoing, send: () => Promise<SentMessage>): Promise<boolean> {
  const id = await WaMessageRepository.savePending({
    waId: out.waId,
    type: out.type,
    payload: out.intended,
    replyToId: out.replyToId ?? null,
    orderId: out.orderId ?? null,
  });
  if (id === null) return false;

  let sent: SentMessage;
  try {
    sent = await send();
  } catch (err) {
    await WaMessageRepository.markSendFailed(id, err instanceof Error ? err.message : String(err));
    throw err;
  }
  await WaMessageRepository.markSent(id, sent.wamid, sent.payload as Prisma.InputJsonValue).catch((err) =>
    console.error(`[WhatsappService] message ${id} was sent but is still marked pending:`, err),
  );
  return true;
}

// The client and the inbound message (wa_messages.id) we are answering.
// One inbound message gets one reply at most (wa_messages.reply_to_id is unique).
// t: the bot's texts in the client's language
type Inbound = { client: ClientSummary; messageId: number; receivedAt: Date; t: BotTexts };

async function replyText(to: Inbound, body: string): Promise<void> {
  await sendSaved(
    { waId: to.client.waId, type: "text", intended: { body }, replyToId: to.messageId },
    () => sendText(to.client.waId, body),
  );
}

async function replyButtons(to: Inbound, body: string, buttons: ReplyButton[]): Promise<void> {
  await sendSaved(
    { waId: to.client.waId, type: "interactive", intended: { body, buttons }, replyToId: to.messageId },
    () => sendButtons(to.client.waId, body, buttons),
  );
}

async function sendMenu(to: Inbound): Promise<void> {
  // The name we have for the client, otherwise their WhatsApp profile name (null if neither).
  const name = to.client.name ?? to.client.profileName;
  await replyButtons(to, to.t.menu(name), menuButtons(to.t));
}

// Sends the private link to the order page.
// The link is a secret and the database keeps only its hash, so wa_messages gets the text without the url.
async function sendOrderLink(to: Inbound, service: ServiceType): Promise<void> {
  const { url } = await OrderFormService.createLink(to.client, service);
  const body = to.t.form(service, LINK_HOURS);
  const title = to.t.openForm;
  const intended = { body, title };

  await sendSaved(
    { waId: to.client.waId, type: "interactive", intended, replyToId: to.messageId },
    async () => {
      const { wamid } = await sendLinkButton(to.client.waId, body, title, url);
      return { wamid, payload: intended };
    },
  );
}

// The client's answer to a quote, or null when the tapped button is not one of those.
// seenPriceUsd is the price in the message they answered: our staff may have changed it since.
type QuoteAnswer = { orderId: number } & ({ status: "new"; seenPriceUsd: string } | { status: "cancelled" });

function readQuoteAnswer(buttonId: string | undefined): QuoteAnswer | null {
  const confirm = /^confirm_order:(\d{1,9}):(\d{1,6}\.\d{2})$/.exec(buttonId ?? "");
  if (confirm) return { orderId: Number(confirm[1]), status: "new", seenPriceUsd: confirm[2] };
  const decline = /^decline_order:(\d{1,9})$/.exec(buttonId ?? "");
  if (decline) return { orderId: Number(decline[1]), status: "cancelled" };
  return null;
}

// Confirm -> the order becomes "new"; No, thanks -> "cancelled".
// The reply depends on the status the order really has, so an old button or a Meta retry gets a true answer.
async function answerQuote(to: Inbound, { orderId, ...reply }: QuoteAnswer): Promise<void> {
  const current = await OrderRepository.answerQuote(orderId, to.client.id, reply);
  if (current === null) return sendMenu(to); // not an order of this client

  if (current === "quote") {
    // They confirmed an old price: show the new one and let them decide
    const order = await OrderRepository.findById(orderId);
    if (!order?.priceUsd) return sendMenu(to);
    const { body, buttons } = quoteMessage(toQuote(order, order.priceUsd), to.t);
    return replyButtons(to, `${to.t.priceChanged}\n\n${body}`, buttons);
  }

  if (current === "cancelled") {
    return replyButtons(to, to.t.declined(orderId), menuButtons(to.t));
  }
  if (reply.status === "cancelled") {
    return replyButtons(to, to.t.tooLateToDecline(orderId), [talkToUs(to.t)]);
  }
  if (current === "new") {
    return replyText(to, to.t.confirmed(orderId));
  }
  return replyText(to, to.t.alreadyConfirmed(orderId));
}

// The reply goes first: if sending fails, the bot is not paused yet, so the next try answers the client.
// If pausing fails after the reply was sent, the retry finds the reply saved, skips it and only pauses.
async function handOverToHuman(to: Inbound, words: string): Promise<void> {
  await replyText(to, words);
  await ConversationRepository.pauseBot(to.client.id, new Date(Date.now() + HUMAN_HOURS * 60 * 60 * 1000));
}

// Is our staff talking to this client? When humanUntil has passed, the bot takes over again.
async function isWithHuman(conversation: ConversationSummary): Promise<boolean> {
  if (conversation.mode !== "human") return false;
  if (!conversation.humanUntil || conversation.humanUntil > new Date()) return true;
  await ConversationRepository.resumeBot(conversation.clientId);
  return false;
}

// Chooses the answer: the button the client tapped, or the menu for anything else they send.
async function answer(to: Inbound, message: WaInboundMessage): Promise<void> {
  const conversation = await ConversationRepository.findOrCreate(to.client.id, to.receivedAt);
  const buttonId = message.interactive?.button_reply?.id;

  // Before the check below: an answer to a quote counts even while our staff is talking to the client,
  // otherwise the client taps Confirm and the order is silently lost.
  const quoteAnswer = readQuoteAnswer(buttonId);
  if (quoteAnswer) return answerQuote(to, quoteAnswer);

  if (await isWithHuman(conversation)) return;
  if (STAFF_TYPES.has(message.type)) return handOverToHuman(to, to.t.media);

  switch (buttonId) {
    case BUTTON.sendPackage:
      return sendOrderLink(to, "package");
    case BUTTON.buyBring:
      return sendOrderLink(to, "errand");
    case BUTTON.talkToUs:
      return handOverToHuman(to, to.t.human);
    default:
      return sendMenu(to);
  }
}

// The client writes in another language than the one we have for them: save it. It is then also the language of the
// order page and of the messages about their orders. A tap on a button or "ok" tells nothing, and changes nothing.
async function followLanguage(client: ClientSummary, message: WaInboundMessage): Promise<ClientSummary> {
  const language = message.type === "text" ? detectLanguage(message.text?.body ?? "") : null;
  if (!language || language === client.language) return client;
  return ClientRepository.update(client.id, { language });
}

// A message as it is saved: what WhatsApp sent, with the client's profile name, which came next to it
type SavedMessage = WaInboundMessage & { profileName?: string };

const clientOf = (row: QueuedMessage) =>
  ClientRepository.findOrCreateByWaId(row.waId, (row.payload as SavedMessage).profileName ?? null);

// What the quote message shows
type QuoteMessage = Pick<OrderFormQuote, "orderId" | "service" | "size" | "pickupArea" | "dropoffArea"> & {
  priceUsd: string;
};

// The name of a place in the price message: its area or, without a pin, the start of the address the client wrote
const ADDRESS_LENGTH = 60;
function shownPlace(area: { name: string } | null, place: OrderWithNames["pickup"]): string | null {
  if (area) return area.name;
  if (place.lat !== null || !place.details) return null; // with a pin, details are only directions for the rider
  const letters = [...place.details.replace(/\s+/g, " ")]; // not cut in the middle of an emoji
  return letters.length > ADDRESS_LENGTH ? `${letters.slice(0, ADDRESS_LENGTH).join("").trimEnd()}…` : letters.join("");
}

const toQuote = (order: OrderWithNames, priceUsd: string): QuoteMessage => ({
  orderId: order.id,
  service: order.service,
  size: order.size,
  pickupArea: shownPlace(order.pickupArea, order.pickup),
  dropoffArea: shownPlace(order.dropoffArea, order.dropoff),
  priceUsd,
});

function quoteMessage(quote: QuoteMessage, t: BotTexts): { body: string; buttons: ReplyButton[] } {
  const body = t.quote({ ...quote, from: quote.pickupArea, to: quote.dropoffArea });
  const buttons: ReplyButton[] = [
    { id: `${BUTTON.confirmOrder}${quote.orderId}:${quote.priceUsd}`, title: t.confirm },
    { id: `${BUTTON.declineOrder}${quote.orderId}`, title: t.decline },
  ];
  return { body, buttons };
}

// Sends a message about an order that does not answer an inbound message.
// Saved as "pending" before it is sent, like every message (see sendSaved).
// Returns false when it could not be saved or sent: the order itself is already saved and stays as it is.
// WhatsApp refuses it when the client has not written to us for 24 hours.
async function notify(waId: string, orderId: number, body: string, buttons: ReplyButton[]): Promise<boolean> {
  try {
    return await sendSaved({ waId, type: "interactive", intended: { body, buttons }, orderId }, () =>
      sendButtons(waId, body, buttons),
    );
  } catch (err) {
    console.error(`[WhatsappService] message about order ${orderId}:`, err);
    return false;
  }
}

// What the client is told at each step of the delivery.
// The rider's reason for "failed" is not in it: it is written for our staff, often in the rider's language.
export type DeliveryStep = "assigned" | "picked_up" | "delivered" | "failed";

function stepMessage(step: DeliveryStep, order: OrderWithNames, t: BotTexts): string {
  switch (step) {
    case "assigned":
      return t.assigned(order.id, order.rider?.name ?? null);
    case "picked_up":
      return t.pickedUp(order.id);
    case "delivered":
      return t.delivered(order.id);
    case "failed":
      return t.failed(order.id);
  }
}

// Who gets a message about an order
type Recipient = { waId: string; language: Language | null };

export class WhatsappService {
  // After the order form, when the price is known: the price with Confirm and No, thanks buttons.
  static async sendQuote(to: Recipient, quote: QuoteMessage): Promise<boolean> {
    const { body, buttons } = quoteMessage(quote, textsFor(to.language));
    return notify(to.waId, quote.orderId, body, buttons);
  }

  // The same message, when our staff set the price of an order
  static async sendStaffQuote(to: Recipient, order: OrderWithNames, priceUsd: string): Promise<boolean> {
    return WhatsappService.sendQuote(to, toQuote(order, priceUsd));
  }

  // After the order form, when our staff must set the price
  static async sendPriceLater(to: Recipient, orderId: number): Promise<boolean> {
    const t = textsFor(to.language);
    return notify(to.waId, orderId, t.priceLater(orderId), [talkToUs(t)]);
  }

  // Our staff cancelled the order
  static async sendCancelled(to: Recipient, orderId: number): Promise<boolean> {
    const t = textsFor(to.language);
    return notify(to.waId, orderId, t.cancelled(orderId), [talkToUs(t)]);
  }

  // A rider has the order, picked it up, delivered it or could not. null = the order has no client to tell.
  static async sendStep(step: DeliveryStep, order: OrderWithNames): Promise<boolean | null> {
    if (!order.client) return null;
    const t = textsFor(order.client.language);
    return notify(order.client.waId, order.id, stepMessage(step, order, t), [talkToUs(t)]);
  }

  // A failed order is tried again, as a new order with its own number and fee
  static async sendRetry(order: OrderWithNames, failedId: number): Promise<boolean | null> {
    if (!order.client || order.priceUsd === null) return null;
    const t = textsFor(order.client.language);
    return notify(order.client.waId, order.id, t.retry(order.id, failedId, order.priceUsd), [talkToUs(t)]);
  }

  // Our staff answer a client themselves. Saved with who wrote it. false -> it was not sent.
  static async sendStaffText(waId: string, body: string, sentBy: { userId: string; name: string }): Promise<boolean> {
    try {
      return await sendSaved({ waId, type: "text", intended: { body, sentBy } }, async () => {
        const { wamid, payload } = await sendText(waId, body);
        return { wamid, payload: { ...payload, sentBy } };
      });
    } catch (err) {
      console.error("[WhatsappService] message of our staff:", err);
      return false;
    }
  }

  // POST /api/whatsapp/webhook  (the signature was already checked by the route)
  // Only saves the messages, so Meta gets its answer at once. Returns who wrote: inbox-service.ts handles them.
  static async saveWebhook(body: unknown): Promise<string[]> {
    const payload = webhookPayload.parse(body);
    if (payload.object !== "whatsapp_business_account") return [];

    const waIds: string[] = [];
    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (change.field !== "messages") continue;
        for (const message of change.value.messages ?? []) {
          const profileName = change.value.contacts?.find((c) => c.wa_id === message.from)?.profile?.name;
          const saved: SavedMessage = { ...message, profileName };
          await WaMessageRepository.saveInbound({
            wamid: message.id,
            waId: message.from,
            type: message.type,
            payload: saved as Prisma.InputJsonValue, // came from JSON.parse, so it is plain JSON
          });
          waIds.push(message.from);
        }
      }
    }
    return waIds;
  }

  // Answers one saved message. Can be called again after a failure: a reply that was sent is never sent twice.
  static async handleSaved(row: QueuedMessage): Promise<void> {
    const message = row.payload as SavedMessage;
    const found = await clientOf(row);
    if (SILENT_STATUSES.has(found.status) || SILENT_TYPES.has(message.type)) return;
    const client = await followLanguage(found, message);
    await answer(
      { client, messageId: row.id, receivedAt: row.createdAt, t: textsFor(client.language) },
      message,
    );
  }

  // The bot could not answer, even after trying again: the client appears in our staff's Messages.
  static async leaveToStaff(row: QueuedMessage): Promise<void> {
    const client = await clientOf(row);
    if (SILENT_STATUSES.has(client.status)) return;
    await ConversationRepository.findOrCreate(client.id, row.createdAt);
    await ConversationRepository.pauseBot(client.id, new Date(Date.now() + HUMAN_HOURS * 60 * 60 * 1000));
  }
}
