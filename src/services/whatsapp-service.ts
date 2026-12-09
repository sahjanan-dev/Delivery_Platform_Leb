import { ClientRepository } from "@/repository/client-repository";
import { WaMessageRepository } from "@/repository/waMessage-repository";
import { sendText } from "@/lib/whatsapp";
import type { Prisma } from "@/app/generated/prisma/client";
import type { ClientSummary } from "@/types/client-type";
import { webhookPayload, type WaContact, type WaInboundMessage } from "@/types/whatsapp-type";

// What happens when a client writes to us on WhatsApp:
//   1. save the message in wa_messages (a wamid seen before = Meta retrying -> skip it)
//   2. find the client by wa_id, or create them on their first message
//   3. answer
//   4. save our reply and mark the message as handled
//
// For now every message gets the same greeting. The chatbot steps (conversations.state)
// come later and replace replyFor().

// Clients we must not answer automatically.
const SILENT_STATUSES = new Set<ClientSummary["status"]>(["blocked","inactive","do_not_deliver"]);

function greetingFor(client: ClientSummary): string {
  // Use the confirmed name if we have one, 
  //otherwise the client's WhatsApp profile name (null if neither).
  const name = client.name ?? client.profileName;
  // Greet the client by name if we know it,
  //  otherwise send the greeting without a name.
  return name
    ? `Hi ${name}! 👋 Thanks for contacting us. How can we help you today?`
    : "Hi! 👋 Thanks for contacting us. How can we help you today?";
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

    if (!SILENT_STATUSES.has(client.status)) {
      const sent = await sendText(client.waId, greetingFor(client));
      await WaMessageRepository.saveOutbound({
        wamid: sent.wamid,
        direction: "out",
        waId: client.waId,
        type: "text",
        payload: sent.payload as Prisma.InputJsonValue,
        status: "sent",
      });
    }

    await WaMessageRepository.markProcessed(messageId);
  } catch (err) {
    await WaMessageRepository.markFailed(messageId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

export class WhatsappService {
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
