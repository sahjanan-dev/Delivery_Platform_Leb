import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type { ConversationMessage, WaitingClient } from "@/types/conversation-type";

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

// The parts we read of a message as it is saved: what WhatsApp sent us, or what we sent
type File = { id?: string; caption?: string; filename?: string };
type Payload = {
  text?: { body?: string };
  interactive?: { button_reply?: { title?: string }; body?: { text?: string } };
  body?: string; // ours, not sent yet or refused, or with the secret link left out
  sentBy?: { name?: string };
  audio?: File;
  image?: File;
  video?: File;
  document?: File;
};
const FILE_TYPES = ["audio", "image", "video", "document"] as const;

const fileOf = (type: string, payload: Payload): File | undefined => {
  const fileType = FILE_TYPES.find((t) => t === type);
  return fileType && payload[fileType];
};

type MessageRow = {
  id: number;
  type: string;
  direction: string;
  status: string | null;
  payload: Prisma.JsonValue;
  createdAt: Date;
};

function toMessage({ id, type, direction, status, createdAt, ...row }: MessageRow): ConversationMessage {
  const payload = (row.payload ?? {}) as Payload;
  const inbound = direction === "in";
  const file = inbound ? fileOf(type, payload) : undefined;
  const text =
    payload.text?.body ??
    payload.interactive?.button_reply?.title ??
    payload.interactive?.body?.text ??
    payload.body ??
    file?.caption ??
    file?.filename ??
    null;
  return {
    id,
    from: inbound ? "client" : payload.sentBy ? "staff" : "bot",
    staffName: inbound ? null : (payload.sentBy?.name ?? null),
    type,
    text,
    hasFile: file?.id !== undefined,
    failed: !inbound && status === "failed",
    createdAt,
  };
}

const MAX_WAITING = 50;
const LAST_MESSAGES = 12;

export class ConversationRepository {
  // The clients our staff must answer, the longest wait first, with their last messages.
  static async findWaiting(): Promise<WaitingClient[]> {
    try {
      const rows = await prisma.conversation.findMany({
        where: { mode: "human", client: { erasedAt: null } },
        orderBy: [{ lastInboundAt: "asc" }, { id: "asc" }],
        take: MAX_WAITING,
        select: {
          clientId: true,
          lastInboundAt: true,
          client: { select: { name: true, profileName: true, waId: true } },
        },
      });
      return await Promise.all(
        rows.map(async ({ client, ...row }) => {
          const messages = await prisma.waMessage.findMany({
            where: { waId: client.waId },
            orderBy: { id: "desc" },
            take: LAST_MESSAGES,
            select: { id: true, type: true, direction: true, status: true, payload: true, createdAt: true },
          });
          const shown = messages.reverse().map(toMessage);
          return {
            ...row,
            name: client.name ?? client.profileName,
            waId: client.waId,
            // The bot's messages (a step of their order, for example) are not an answer
            answered: shown.findLast((m) => m.from !== "bot" && !m.failed)?.from === "staff",
            messages: shown,
          };
        }),
      );
    } catch (err) {
      throw databaseError(err, "load the waiting clients");
    }
  }

  // Our staff answer this client, so the bot stays silent until humanUntil.
  // null -> the client is not with our staff any more
  static async keepWithStaff(
    clientId: number,
    humanUntil: Date,
  ): Promise<{ waId: string; lastInboundAt: Date | null } | null> {
    try {
      const rows = await prisma.conversation.updateManyAndReturn({
        where: { clientId, mode: "human", client: { erasedAt: null } },
        data: { humanUntil, pausedBy: "staff", updatedAt: new Date() },
        select: { lastInboundAt: true, client: { select: { waId: true } } },
      });
      return rows[0] ? { waId: rows[0].client.waId, lastInboundAt: rows[0].lastInboundAt } : null;
    } catch (err) {
      throw databaseError(err, "keep the conversation with staff");
    }
  }

  // The file in a message of this client. null -> no such message, or it has no file.
  static async findMedia(clientId: number, messageId: number): Promise<{ mediaId: string; fileName: string | null } | null> {
    try {
      const client = await prisma.client.findUnique({ where: { id: clientId }, select: { waId: true } });
      if (!client) return null;
      const message = await prisma.waMessage.findFirst({
        where: { id: messageId, waId: client.waId, direction: "in" },
        select: { type: true, payload: true },
      });
      const file = message && fileOf(message.type, (message.payload ?? {}) as Payload);
      return file?.id ? { mediaId: file.id, fileName: file.filename ?? null } : null;
    } catch (err) {
      throw databaseError(err, "load this file");
    }
  }

  // Our staff are done with this client: the bot answers again.
  // false -> the client wrote since our staff looked, or was not waiting any more
  static async backToBot(clientId: number, lastInboundAt: Date): Promise<boolean> {
    try {
      const { count } = await prisma.conversation.updateMany({
        where: { clientId, mode: "human", lastInboundAt },
        data: { mode: "bot", humanUntil: null, pausedBy: null, updatedAt: new Date() },
      });
      return count > 0;
    } catch (err) {
      throw databaseError(err, "hand the conversation back to the bot");
    }
  }

  // The client's conversation, created on their first message. Also records when they last wrote to us.
  // receivedAt: when their message came, which can be earlier than now (it waited in the queue).
  // If two first messages race and one gets P2002, the conversation now exists, so it is loaded instead.
  static async findOrCreate(clientId: number, receivedAt: Date): Promise<ConversationSummary> {
    try {
      return await prisma.conversation.upsert({
        where: { clientId },
        create: { clientId, lastInboundAt: receivedAt },
        update: { lastInboundAt: receivedAt, updatedAt: new Date() },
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
