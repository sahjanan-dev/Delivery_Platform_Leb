import { downloadMedia } from "@/lib/whatsapp";
import { ConversationRepository } from "@/repository/conversation-repository";
import { WhatsappService } from "@/services/whatsapp-service";
import { AppException } from "@/exceptions/app-exception";
import { ConflictException } from "@/exceptions/conflict-exception";
import { GoneException } from "@/exceptions/gone-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { StaffActor } from "@/types/actor-types";
import {
  backToBot,
  conversationClient,
  conversationMedia,
  staffReply,
  type WaitingClient,
} from "@/types/conversation-type";

const HOUR = 60 * 60 * 1000;
const WINDOW = 24 * HOUR; // WhatsApp refuses free text later than this after the client's last message
const BOT_SILENT = 12 * HOUR; // counted again from each answer of our staff

const changed = (message: string) => new ConflictException(message, "CONVERSATION_CHANGED");

export class ConversationService {
  // GET /api/conversations: who waits for our staff. Those without an answer first, then the longest wait.
  static async listWaiting(): Promise<{ data: WaitingClient[] }> {
    const clients = await ConversationRepository.findWaiting();
    return { data: clients.sort((a, b) => Number(a.answered) - Number(b.answered)) };
  }

  // POST /api/conversations/:clientId/back-to-bot  { seen }
  static async backToBot(params: unknown, body: unknown): Promise<{ clientId: number }> {
    const { clientId } = conversationClient.parse(params);
    const { seen } = backToBot.parse(body);
    if (!(await ConversationRepository.backToBot(clientId, seen.lastInboundAt))) {
      throw changed("This client wrote again, or a colleague already handled them. Look at the list again.");
    }
    return { clientId };
  }

  // POST /api/conversations/:clientId/reply  { text }
  // The bot's silence is extended before sending: an error after the client got the text would make our staff send it twice.
  static async reply(params: unknown, body: unknown, actor: StaffActor): Promise<{ clientId: number }> {
    const { clientId } = conversationClient.parse(params);
    const { text } = staffReply.parse(body);
    const client = await ConversationRepository.keepWithStaff(clientId, new Date(Date.now() + BOT_SILENT));
    if (!client) throw changed("This client is back with the bot. Look at the list again.");
    if (!client.lastInboundAt || Date.now() - client.lastInboundAt.getTime() > WINDOW) {
      throw new ConflictException(
        "WhatsApp does not allow a message more than 24 hours after the client's last one. Please call them.",
        "WINDOW_CLOSED",
      );
    }
    if (!(await WhatsappService.sendStaffText(client.waId, text, { userId: actor.userId, name: actor.name }))) {
      throw new AppException(502, "SEND_FAILED", "WhatsApp did not send your message. Try again, or call the client.");
    }
    return { clientId };
  }

  // GET /api/conversations/:clientId/media/:messageId
  // The file stays at Meta: we only pass it on, and keep no copy.
  static async getMedia(params: unknown): Promise<{ file: Response; mimeType: string; fileName: string | null }> {
    const { clientId, messageId } = conversationMedia.parse(params);
    const media = await ConversationRepository.findMedia(clientId, messageId);
    if (!media) throw new NotFoundException("This message has no file.");
    const found = await downloadMedia(media.mediaId);
    if (!found) throw new GoneException("WhatsApp does not have this file any more: it keeps them for 7 days.");
    return { ...found, fileName: media.fileName };
  }
}
