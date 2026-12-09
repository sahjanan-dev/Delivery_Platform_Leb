import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";

// wa_messages is the log of every WhatsApp message, in and out.
// wamid is unique, so saving an inbound message twice is refused (P2002): that is how
// Meta's webhook retries are recognised and not answered a second time.
// direction is "in" (client -> us) or "out" (us -> client).

export type SaveWaMessage = {
  wamid: string;
  direction: "in" | "out";
  waId: string;
  type: string;
  payload: Prisma.InputJsonValue;
  status?: string | null;
  processedAt?: Date | null;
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

  static async saveOutbound(data: SaveWaMessage): Promise<void> {
    try {
      await prisma.waMessage.create({ data });
    } catch (err) {
      throw databaseError(err, "save the WhatsApp reply");
    }
  }
}
