import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";

// wa_messages is the log of every WhatsApp message, in and out.
// wamid is unique, so saving an inbound message twice is refused (P2002): that is how
// Meta's webhook retries are recognised and not answered a second time.
// direction is "in" (client -> us) or "out" (us -> client).
//
// Our messages are saved BEFORE they are sent, so a message is never sent without a row:
//   savePending  -> status "pending", with a temporary wamid ("pending:<uuid>") until Meta gives the real one
//   markSent     -> status "sent", the real wamid and payload
//   markSendFailed -> status "failed": WhatsApp refused it, it may be sent again
// A reply points at the inbound message it answers (replyToId, unique): when Meta retries the webhook,
// savePending finds the reply already there and returns null, so the client does not get it twice.

export type SaveWaMessage = {
  wamid: string;
  direction: "in" | "out";
  waId: string;
  type: string;
  payload: Prisma.InputJsonValue;
  status?: string | null;
  processedAt?: Date | null;
};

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
  // Saves an inbound message. Returns its id, or null when this wamid was already saved
  // and handled (a retry from Meta). A saved but unhandled message (processedAt null, the
  // last attempt crashed) is returned again so it can be retried.
  //The return type is number (for row id)| null: null means the message was already handled.
  static async saveInboundIfNew(data: SaveWaMessage): Promise<number | null> {
    try {
      const row = await prisma.waMessage.create({ data, select: { id: true } });
      return row.id;
    } catch (err) {
      if (!isPrismaError(err, "P2002")) throw databaseError(err, "save the WhatsApp message");
    }
    try {
      const existing = await prisma.waMessage.findUnique({
        where: { wamid: data.wamid },
        select: { id: true, processedAt: true },
      });
      return existing && !existing.processedAt ? existing.id : null;
    } catch (err) {
      throw databaseError(err, "load the WhatsApp message");
    }
  }

  static async markProcessed(id: number): Promise<void> {
    try {
      await prisma.waMessage.update({ where: { id }, data: { processedAt: new Date(), lastError: null } });
    } catch (err) {
      throw databaseError(err, "mark the WhatsApp message as handled");
    }
  }

  // Keeps the reason a message could not be handled, for the logs and a later retry.
  static async markFailed(id: number, error: string): Promise<void> {
    try {
      await prisma.waMessage.update({
        where: { id },
        data: { attempts: { increment: 1 }, lastError: error.slice(0, 2000) },
      });
    } catch (err) {
      console.error("[WaMessageRepository] mark the WhatsApp message as  failed:", err);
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
