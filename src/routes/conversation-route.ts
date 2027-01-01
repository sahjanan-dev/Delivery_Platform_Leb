import { ConversationService } from "@/services/conversation-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";
import type { StaffActor } from "@/types/actor-types";

// All HTTP handlers for conversations live here.
// Next.js finds them through the small files in src/app/api/conversations/ that re-export them.
// The API is described in docs/api/conversations.md. ADMIN and DISPATCHER only: it shows clients' messages.

type Ctx = { params: Promise<{ clientId: string }> };
type MediaCtx = { params: Promise<{ clientId: string; messageId: string }> };

// Shown inside our page. Everything else is only downloaded: a file from a client must never run as a page of our site.
const SHOWN = /^(audio\/[\w.+-]+|video\/(mp4|3gpp)|image\/(jpeg|png|webp))$/;

async function requireStaff(req: Request): Promise<StaffActor> {
  const actor = await getUserActor(req);
  if (actor.role === "BUSINESS") throw new ForbiddenException("Only admins and dispatchers can see clients' messages.");
  return actor;
}

export class ConversationRoute {
  // GET /api/conversations
  static async listWaiting(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ConversationService.listWaiting());
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/conversations/:clientId/back-to-bot  { seen }
  static async backToBot(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ConversationService.backToBot(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/conversations/:clientId/reply  { text }
  static async reply(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const actor = await requireStaff(req);
      return json(await ConversationService.reply(await params, await req.json(), actor));
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/conversations/:clientId/media/:messageId  (the voice note, photo, video or file itself)
  static async media(req: Request, { params }: MediaCtx): Promise<Response> {
    try {
      await requireStaff(req);
      const { file, mimeType, fileName } = await ConversationService.getMedia(await params);
      const type = mimeType.split(";")[0].trim().toLowerCase();
      const shown = SHOWN.test(type);
      const headers = new Headers({
        "Content-Type": shown ? type : "application/octet-stream",
        "Content-Disposition": shown
          ? "inline"
          : `attachment; filename*=UTF-8''${encodeURIComponent(fileName ?? "file")}`,
        "Cache-Control": "private, no-store", // a client's file: no copy stays after signing out
        "X-Content-Type-Options": "nosniff",
      });
      const size = file.headers.get("content-length");
      // A compressed answer is unpacked by fetch, so its length would be wrong
      if (size && !file.headers.get("content-encoding")) headers.set("Content-Length", size);
      return new Response(file.body, { headers });
    } catch (err) {
      return handleError(err);
    }
  }
}
