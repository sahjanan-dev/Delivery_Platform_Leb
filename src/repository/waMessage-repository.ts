import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";

// wa_messages is the log of every WhatsApp message, in and out.
// wamid is unique, so saving an inbound message twice is refused (P2002): that is how
// Meta's webhook retries are recognised and not answered a second time.
// A message from a client without processedAt is still to handle: these rows are the queue of inbox-service.ts.
// direction is "in" (client -> us) or "out" (us -> client).
//
// Our messages are saved BEFORE they are sent, so a message is never sent without a row:
//   savePending  -> status "pending", with a temporary wamid ("pending:<uuid>") until Meta gives the real one
//   markSent     -> status "sent", the real wamid and payload
//   markSendFailed -> status "failed": WhatsApp refused it, it may be sent again
// A reply points at the inbound message it answers (replyToId, unique): when Meta retries the webhook,
// savePending finds the reply already there and returns null, so the client does not get it twice.

export type SaveInbound = { wamid: string; waId: string; type: string; payload: Prisma.InputJsonValue };

// A message from a client, claimed from the queue. attempts: how many times it failed before.
const queuedSelect = {
  id: true,
  waId: true,
  payload: true,
  attempts: true,
  createdAt: true,
} satisfies Prisma.WaMessageSelect;
export type QueuedMessage = Prisma.WaMessageGetPayload<{ select: typeof queuedSelect }>;

const MAX_DUE_CLIENTS = 20; // per sweep

// A message we are about to send. payload is what we mean to send; markSent replaces it with what was sent.
export type SavePendingWaMessage = {
  waId: string;
  type: string;
  payload: Prisma.InputJsonValue;
  replyToId?: number | null; // the inbound message (wa_messages.id) this answers
  orderId?: number | null;
};

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[WaMessageRepository] ${action} failed:`, err);
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

export class WaMessageRepository {
  // Puts a message from a client in the queue. Already there (Meta sent it again) -> nothing changes.
  static async saveInbound(data: SaveInbound): Promise<void> {
    try {
      await prisma.waMessage.create({ data: { ...data, direction: "in" }, select: { id: true } });
    } catch (err) {
      if (!isPrismaError(err, "P2002")) throw databaseError(err, "save the WhatsApp message");
    }
  }

  // Takes the client's oldest message that is not handled, and keeps others away from it until leaseUntil.
  // null -> nothing to handle, or the oldest one must wait or is being handled: the later ones wait behind it.
  static async claimNext(waId: string, leaseUntil: Date): Promise<QueuedMessage | null> {
    try {
      const oldest = await prisma.waMessage.findFirst({
        where: { waId, direction: "in", processedAt: null },
        orderBy: { id: "asc" },
        select: queuedSelect,
      });
      if (!oldest) return null;
      // The update is the check, so two workers can't both get it
      const { count } = await prisma.waMessage.updateMany({
        where: {
          id: oldest.id,
          processedAt: null,
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
        },
        data: { nextAttemptAt: leaseUntil },
      });
      return count === 1 ? oldest : null;
    } catch (err) {
      throw databaseError(err, "take the next WhatsApp message");
    }
  }

  // The clients with a message to try again, or one saved before savedBefore that nobody took
  static async findDueClients(savedBefore: Date): Promise<string[]> {
    try {
      const rows = await prisma.waMessage.findMany({
        where: {
          direction: "in",
          processedAt: null,
          OR: [{ nextAttemptAt: { lte: new Date() } }, { nextAttemptAt: null, createdAt: { lt: savedBefore } }],
        },
        distinct: ["waId"],
        orderBy: { id: "asc" },
        take: MAX_DUE_CLIENTS,
        select: { waId: true },
      });
      return rows.map((row) => row.waId);
    } catch (err) {
      throw databaseError(err, "look for waiting WhatsApp messages");
    }
  }

  static async markProcessed(id: number): Promise<void> {
    try {
      await prisma.waMessage.update({ where: { id }, data: { processedAt: new Date(), lastError: null } });
    } catch (err) {
      throw databaseError(err, "mark the WhatsApp message as handled");
    }
  }

  // It could not be handled: keeps why, and when to try again.
  static async markFailed(id: number, error: string, nextAttemptAt: Date): Promise<void> {
    try {
      await prisma.waMessage.update({
        where: { id },
        data: { attempts: { increment: 1 }, lastError: error.slice(0, 2000), nextAttemptAt },
      });
    } catch (err) {
      throw databaseError(err, "mark the WhatsApp message as failed");
    }
  }

  // It failed too many times: out of the queue, with the reason kept.
  static async giveUp(id: number, error: string): Promise<void> {
    try {
      await prisma.waMessage.update({
        where: { id },
        data: { attempts: { increment: 1 }, lastError: error.slice(0, 2000), processedAt: new Date() },
      });
    } catch (err) {
      throw databaseError(err, "take the WhatsApp message out of the queue");
    }
  }

  // Saves a message we are about to send. Returns its id, or null when it must not be sent:
  // this inbound message (replyToId) already has a reply that is sent or being sent.
  // A reply whose send failed is taken back (status "pending" again) so the retry can send it.
  static async savePending(data: SavePendingWaMessage): Promise<number | null> {
    try {
      const row = await prisma.waMessage.create({
        data: { ...data, wamid: `pending:${randomUUID()}`, direction: "out", status: "pending" },
        select: { id: true },
      });
      return row.id;
    } catch (err) {
      if (!(data.replyToId != null && isPrismaError(err, "P2002"))) throw databaseError(err, "save the WhatsApp reply");
    }
    try {
      // Only a failed reply can be taken back; the update is the check, so two retries can't both get it
      const { count } = await prisma.waMessage.updateMany({
        where: { replyToId: data.replyToId, status: "failed" },
        data: { status: "pending", payload: data.payload, type: data.type },
      });
      if (count === 0) return null;
      const row = await prisma.waMessage.findUnique({ where: { replyToId: data.replyToId }, select: { id: true } });
      return row?.id ?? null;
    } catch (err) {
      throw databaseError(err, "load the WhatsApp reply");
    }
  }

  // WhatsApp accepted the message: keep its real wamid (delivery receipts come with it) and what was sent.
  static async markSent(id: number, wamid: string, payload: Prisma.InputJsonValue): Promise<void> {
    try {
      await prisma.waMessage.update({ where: { id }, data: { wamid, payload, status: "sent", lastError: null } });
    } catch (err) {
      throw databaseError(err, "mark the WhatsApp reply as sent");
    }
  }

  // WhatsApp refused the message. Never throws: the send error is the one that matters.
  // If this update fails the row stays "pending" and the message is not sent again (better than twice).
  static async markSendFailed(id: number, error: string): Promise<void> {
    try {
      await prisma.waMessage.update({
        where: { id },
        data: { status: "failed", attempts: { increment: 1 }, lastError: error.slice(0, 2000) },
      });
    } catch (err) {
      console.error("[WaMessageRepository] mark the WhatsApp reply as failed:", err);
    }
  }
}
