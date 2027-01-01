import { WaMessageRepository } from "@/repository/waMessage-repository";
import { WhatsappService } from "@/services/whatsapp-service";

// The queue of messages from our clients. It is the table wa_messages itself: a message from a client without
// processedAt is still to handle. So nothing is lost when WhatsApp or the server stops for a while.
//
//   the webhook -> saves the messages, answers Meta at once, and wakes their clients here
//   sweep       -> every 10 seconds: the messages that failed, and those a stopped server left behind
//
// The messages of one client are handled one after the other, in the order they came. Different clients don't wait
// for each other. Several servers can run together: a message is claimed in the database before it is handled.
//
// This needs a server that keeps running ("next start"), not functions that stop after each answer.

const LEASE_MS = 2 * 60_000; // a claimed message is free again after this: its server stopped in the middle
const RETRY_AFTER_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000]; // after the 1st, 2nd... failure. Then our staff get it.
const SWEEP_MS = 10_000;
const FRESH_MS = 5_000; // a new message is handled by the webhook's wake, so the sweep leaves it for a moment

const active = new Set<Promise<void>>();

// Handles what this client sent, oldest first. Stops at a message that must wait: the next ones keep their turn.
async function handleClient(waId: string): Promise<void> {
  for (;;) {
    const message = await WaMessageRepository.claimNext(waId, new Date(Date.now() + LEASE_MS));
    if (!message) return;
    try {
      await WhatsappService.handleSaved(message);
      await WaMessageRepository.markProcessed(message.id);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      const wait = RETRY_AFTER_MS[message.attempts];
      console.error(`[InboxService] message ${message.id}, try ${message.attempts + 1}:`, err);
      if (wait !== undefined) {
        await WaMessageRepository.markFailed(message.id, error, new Date(Date.now() + wait));
        return;
      }
      // Our staff first: if this fails too, the message stays in the queue and is tried again after the lease
      await WhatsappService.leaveToStaff(message);
      await WaMessageRepository.giveUp(message.id, error);
    }
  }
}

export class InboxService {
  // Starts handling the messages of these clients, and does not wait for it. Never throws.
  static wake(waIds: string[]): void {
    for (const waId of new Set(waIds)) {
      const work = handleClient(waId)
        .catch((err) => console.error("[InboxService] stopped, the sweep will try again:", err))
        .finally(() => active.delete(work));
      active.add(work);
    }
  }

  // Waits until what was started here is done (for the tests)
  static async idle(): Promise<void> {
    while (active.size > 0) await Promise.all(active);
  }

  static async sweep(): Promise<void> {
    if (active.size > 0) return; // still busy: the next sweep takes the rest
    InboxService.wake(await WaMessageRepository.findDueClients(new Date(Date.now() - FRESH_MS)));
  }

  // Called once when the server starts (src/instrumentation.ts)
  static start(): void {
    const shared = globalThis as unknown as { inboxTimer?: NodeJS.Timeout };
    clearInterval(shared.inboxTimer); // "next dev" can call this again after a change
    shared.inboxTimer = setInterval(() => {
      InboxService.sweep().catch((err) => console.error("[InboxService] sweep failed:", err));
    }, SWEEP_MS);
    shared.inboxTimer.unref(); // never keeps a stopping server alive
  }
}
