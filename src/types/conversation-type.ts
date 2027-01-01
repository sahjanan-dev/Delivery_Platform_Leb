import { z } from "zod";

// Clients who wait for our staff: they tapped "Talk to us", or sent something the bot can't read (a voice note, a photo).
// The bot says nothing to them meanwhile. The API is described in docs/api/conversations.md.

const urlId = z.coerce.number().int().positive().max(2147483647);

// Route params: /api/conversations/:clientId/...
export const conversationClient = z.object({ clientId: urlId });
export const conversationMedia = z.object({ clientId: urlId, messageId: urlId });

// Body of POST /api/conversations/:clientId/back-to-bot
// lastInboundAt as the screen showed it: if the client wrote again since, our staff must see that first.
export const backToBot = z.object({ seen: z.object({ lastInboundAt: z.coerce.date() }).strict() }).strict();

// Body of POST /api/conversations/:clientId/reply. WhatsApp allows 4096 characters in a text.
export const staffReply = z.object({ text: z.string().trim().min(1).max(4000) }).strict();

export type ConversationMessage = {
  id: number;
  from: "client" | "bot" | "staff";
  staffName: string | null; // who of our staff wrote it
  type: string; // text, audio, image, interactive (buttons, or a tapped button), ...
  text: string | null; // the words of a text, the title of a button, the caption of a photo
  hasFile: boolean; // a voice note, photo, video or file: open it with /media/:messageId
  failed: boolean; // ours, and WhatsApp refused it
  createdAt: Date;
};

export type WaitingClient = {
  clientId: number;
  name: string | null;
  waId: string;
  lastInboundAt: Date | null;
  answered: boolean; // our staff wrote after the client's last message
  messages: ConversationMessage[]; // the last ones, oldest first
};
