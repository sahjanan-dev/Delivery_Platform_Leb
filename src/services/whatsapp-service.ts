import { ClientRepository } from "@/repository/client-repository";
import { WaMessageRepository } from "@/repository/waMessage-repository";
import { ConversationRepository, type ConversationSummary } from "@/repository/conversation-repository";
import { OrderRepository } from "@/repository/order-repository";
// orderForm-service imports this file too. That is fine: each uses the other only inside its functions.
import { LINK_HOURS, OrderFormService } from "@/services/orderForm-service";
import { sendButtons, sendLinkButton, sendText, type ReplyButton, type SentMessage } from "@/lib/whatsapp";
import type { Prisma } from "@/app/generated/prisma/client";
import type { ServiceType } from "@/app/generated/prisma/enums";
import type { ClientSummary } from "@/types/client-type";
import type { OrderFormQuote } from "@/types/orderForm-type";
import type { OrderWithNames } from "@/types/order-type";
import { webhookPayload, type WaContact, type WaInboundMessage } from "@/types/whatsapp-type";

// What happens when a client writes to us on WhatsApp:
//   1. save the message in wa_messages (a wamid seen before = Meta retrying -> skip it)
//   2. find the client by wa_id, or create them on their first message
//   3. answer (and save our reply), unless our staff is talking to the client
//   4. mark the message as handled

// Clients we must not answer automatically.
const SILENT_STATUSES = new Set<ClientSummary["status"]>(["blocked","inactive","do_not_deliver"]);

// Messages that need no answer: a reaction is only an emoji put on (or removed from) another message.
const SILENT_TYPES = new Set(["reaction"]);

// How long the bot stays silent after the client taps "Talk to us".
const HUMAN_HOURS = 12;

// The ids come back in the webhook when a button is tapped. We act on the id and never on the title,
// so the titles can be changed or translated freely (20 characters at most).
const BUTTON = {
  sendPackage: "send_package",
  buyBring: "buy_bring",
  talkToUs: "talk_to_us",
  confirmOrder: "confirm_order:", // + the order id and the price shown, e.g. "confirm_order:152:3.00"
  declineOrder: "decline_order:", // + the order id, e.g. "decline_order:152"
} as const;

const TALK_TO_US: ReplyButton = { id: BUTTON.talkToUs, title: "Talk to us" };

const MENU: ReplyButton[] = [
  { id: BUTTON.sendPackage, title: "Send a package" },
  { id: BUTTON.buyBring, title: "Buy & bring" },
  TALK_TO_US,
];

// Every message we send goes through here: saved as "pending" first, then sent, then marked "sent".
// So a message is never sent without a row, and a reply already saved is never sent a second time.
// Returns false when it was not sent because the inbound message already has its reply (a Meta retry).
// If it can't be saved, nothing is sent and the error is thrown.
// If WhatsApp refuses it, the row is marked "failed" and the error is thrown: Meta's retry sends it again.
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
type Inbound = { client: ClientSummary; messageId: number };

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
  await replyButtons(to, `${name ? `Hi ${name}` : "Hi"} 👋 What can we do for you?`, MENU);
}

// Sends the private link to the order page.
// The link is a secret and the database keeps only its hash, so wa_messages gets the text without the url.
async function sendOrderLink(to: Inbound, service: ServiceType): Promise<void> {
  const { url } = await OrderFormService.createLink(to.client, service);
  const body =
    (service === "errand"
      ? "Tell us what to buy, from where, and where to bring it."
      : "Tell us where to pick up your package and where to deliver it.") +
    `\n\nThe link works once, for ${LINK_HOURS} hours.`;
  const title = "Fill in the order";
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
    const { body, buttons } = quoteMessage(toQuote(order, order.priceUsd));
    return replyButtons(to, `The price has changed.\n\n${body}`, buttons);
  }

  if (current === "cancelled") {
    return replyButtons(to, `Order #${orderId} is cancelled. Need anything else?`, MENU);
  }
  if (reply.status === "cancelled") {
    return replyButtons(to, `Order #${orderId} is already confirmed. To change it, talk to our team.`, [TALK_TO_US]);
  }
  if (current === "new") {
    return replyText(to, `Order #${orderId} is confirmed ✅ We're finding you a rider.`);
  }
  return replyText(to, `Order #${orderId} is already confirmed.`);
}

// The reply goes first: if sending fails, the bot is not paused yet, so Meta's retry answers the client.
// If pausing fails after the reply was sent, the retry finds the reply saved, skips it and only pauses.
async function handOverToHuman(to: Inbound): Promise<void> {
  await replyText(to, "Sure! Someone from our team will reply to you here.");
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
  const conversation = await ConversationRepository.findOrCreate(to.client.id);
  const buttonId = message.interactive?.button_reply?.id;

  // Before the check below: an answer to a quote counts even while our staff is talking to the client,
  // otherwise the client taps Confirm and the order is silently lost.
  const quoteAnswer = readQuoteAnswer(buttonId);
  if (quoteAnswer) return answerQuote(to, quoteAnswer);

  if (await isWithHuman(conversation)) return;

  switch (buttonId) {
    case BUTTON.sendPackage:
      return sendOrderLink(to, "package");
    case BUTTON.buyBring:
      return sendOrderLink(to, "errand");
    case BUTTON.talkToUs:
      return handOverToHuman(to);
    default:
      return sendMenu(to);
  }
}

// Already handled = we found or created the client
// , sent the reply, and set processedAt.

async function handleMessage(message: WaInboundMessage, contacts: WaContact[]): Promise<void> {
  const messageId = await WaMessageRepository.saveInboundIfNew({
    wamid: message.id,
    direction: "in",
    waId: message.from,
    type: message.type,
    payload: message as Prisma.InputJsonValue, // came from JSON.parse, so it is plain JSON
  });
  if (messageId === null) return; // already handled

  try {
    const profileName = contacts.find((c) => c.wa_id === message.from)?.profile?.name ?? null;
    const client = await ClientRepository.findOrCreateByWaId(message.from, profileName);

    if (!SILENT_STATUSES.has(client.status) && !SILENT_TYPES.has(message.type)) {
      await answer({ client, messageId }, message);
    }

    await WaMessageRepository.markProcessed(messageId);
  } catch (err) {
    await WaMessageRepository.markFailed(messageId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

// What the quote message shows
type QuoteMessage = Pick<OrderFormQuote, "orderId" | "service" | "size" | "pickupArea" | "dropoffArea"> & {
  priceUsd: string;
};

const toQuote = (order: OrderWithNames, priceUsd: string): QuoteMessage => ({
  orderId: order.id,
  service: order.service,
  size: order.size,
  pickupArea: order.pickupArea?.name ?? null,
  dropoffArea: order.dropoffArea?.name ?? null,
  priceUsd,
});

// "Package (S)" / "Buy & bring"
function serviceLabel(quote: QuoteMessage): string {
  if (quote.service === "errand") return "Buy & bring";
  return quote.size ? `Package (${quote.size})` : "Package";
}

function quoteMessage(quote: QuoteMessage): { body: string; buttons: ReplyButton[] } {
  const route = `${quote.pickupArea ?? "your pickup point"} → ${quote.dropoffArea ?? "your dropoff point"}`;
  const body =
    `Order #${quote.orderId}\n` +
    `${serviceLabel(quote)}: ${route}\n` +
    `Delivery fee: $${quote.priceUsd}\n\n` +
    "Tap Confirm and we'll find you a rider.";

  const buttons: ReplyButton[] = [
    { id: `${BUTTON.confirmOrder}${quote.orderId}:${quote.priceUsd}`, title: "Confirm" },
    { id: `${BUTTON.declineOrder}${quote.orderId}`, title: "No, thanks" },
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

function stepMessage(step: DeliveryStep, order: OrderWithNames): string {
  const name = `Order #${order.id}`;
  switch (step) {
    case "assigned":
      return `${name}: ${order.rider?.name ?? "A rider"} will deliver your order 🛵 We'll message you once it's picked up.`;
    case "picked_up":
      return `${name} is picked up and on its way 📦`;
    case "delivered":
      return `${name} is delivered ✅ Thank you!`;
    case "failed":
      return `${name}: we're sorry, we couldn't deliver it. Our team will contact you about what comes next.`;
  }
}

export class WhatsappService {
  // After the order form, when the price is known: the price with Confirm and No, thanks buttons.
  static async sendQuote(waId: string, quote: QuoteMessage): Promise<boolean> {
    const { body, buttons } = quoteMessage(quote);
    return notify(waId, quote.orderId, body, buttons);
  }

  // The same message, when our staff set the price of an order
  static async sendStaffQuote(waId: string, order: OrderWithNames, priceUsd: string): Promise<boolean> {
    return WhatsappService.sendQuote(waId, toQuote(order, priceUsd));
  }

  // After the order form, when our staff must set the price
  static async sendPriceLater(waId: string, orderId: number): Promise<boolean> {
    return notify(waId, orderId, `We got your order #${orderId}. Our team will send you the price here soon.`, [
      TALK_TO_US,
    ]);
  }

  // Our staff cancelled the order
  static async sendCancelled(waId: string, orderId: number): Promise<boolean> {
    return notify(waId, orderId, `Order #${orderId} was cancelled. Questions? Talk to our team.`, [TALK_TO_US]);
  }

  // A rider has the order, picked it up, delivered it or could not. null = the order has no client to tell.
  static async sendStep(step: DeliveryStep, order: OrderWithNames): Promise<boolean | null> {
    if (!order.client) return null;
    return notify(order.client.waId, order.id, stepMessage(step, order), [TALK_TO_US]);
  }

  // POST /api/whatsapp/webhook  (the signature was already checked by the route)
  // Messages are handled one after the other so the replies keep the order they came in.
  static async handleWebhook(body: unknown): Promise<void> {
    const payload = webhookPayload.parse(body);
    if (payload.object !== "whatsapp_business_account") return;

    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (change.field !== "messages") continue;
        const contacts = change.value.contacts ?? [];
        for (const message of change.value.messages ?? []) {
          await handleMessage(message, contacts);
        }
      }
    }
  }
}
