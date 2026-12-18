import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";

// conversations has one row per client (clientId is unique): who answers them, the bot or our staff.
//   mode "bot"   -> the bot answers
//   mode "human" -> the bot stays silent until humanUntil (humanUntil null = until staff resume it)
// updatedAt has no @updatedAt in the schema, so the repository sets it on every update.

const summarySelect = {
  id: true,
  clientId: true,
  mode: true,
  humanUntil: true,
  pausedBy: true,
} satisfies Prisma.ConversationSelect;

export type ConversationSummary = Prisma.ConversationGetPayload<{ select: typeof summarySelect }>;

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[ConversationRepository] ${action} failed:`, err);
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

export class ConversationRepository {
  // The client's conversation, created on their first message. Also records when they last wrote to us.
  // If two first messages race and one gets P2002, the conversation now exists, so it is loaded instead.
  static async findOrCreate(clientId: number): Promise<ConversationSummary> {
    const now = new Date();
    try {
      return await prisma.conversation.upsert({
        where: { clientId },
        create: { clientId, lastInboundAt: now },
        update: { lastInboundAt: now, updatedAt: now },
        select: summarySelect,
      });
    } catch (err) {
      if (isPrismaError(err, "P2002")) {
        const existing = await prisma.conversation.findUnique({ where: { clientId }, select: summarySelect });
        if (existing) return existing;
      }
      throw databaseError(err, "find or create the conversation");
    }
  }

  // The client asked for a person: the bot stays silent until humanUntil.
  static async pauseBot(clientId: number, humanUntil: Date): Promise<void> {
    try {
      await prisma.conversation.update({
        where: { clientId },
        data: { mode: "human", humanUntil, pausedBy: "bot", updatedAt: new Date() },
      });
    } catch (err) {
      throw databaseError(err, "hand the conversation over to staff");
    }
  }

  // The bot answers again.
  static async resumeBot(clientId: number): Promise<void> {
    try {
      await prisma.conversation.update({
        where: { clientId },
        data: { mode: "bot", humanUntil: null, pausedBy: null, updatedAt: new Date() },
      });
    } catch (err) {
      throw databaseError(err, "hand the conversation back to the bot");
    }
  }
}
