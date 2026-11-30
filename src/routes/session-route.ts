import { SessionService } from "@/services/session-service";
import { handleError, json } from "@/exceptions/handle-error";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for sessions live here.
// Next.js finds them through the small files in src/app/api/sessions/ that re-export them.
// Every handler first finds out who is asking (getUserActor -> 401/403 if not signed in).

type Ctx = { params: Promise<{ id: string }> };

// Optional JSON body: an empty body means {} (DELETE usually has none)
async function optionalJson(req: Request): Promise<unknown> {
  const text = await req.text();
  return text.trim() ? JSON.parse(text) : {};
}

export class SessionRoute {
  // GET /api/sessions?userId=...&activeOnly=true&limit=20&offset=0
  static async list(req: Request): Promise<Response> {
    try {
      const actor = await getUserActor(req);
      const query = Object.fromEntries(new URL(req.url).searchParams);
      return json(await SessionService.list(actor, query));
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/sessions/me
  static async me(req: Request): Promise<Response> {
    try {
      const actor = await getUserActor(req);
      return json(await SessionService.me(actor));
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/sessions/:id
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const actor = await getUserActor(req);
      return json(await SessionService.getById(actor, await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/sessions/:id  (body optional: { reason })
  static async revoke(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const actor = await getUserActor(req);
      return json(await SessionService.revoke(actor, await params, await optionalJson(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/sessions/revoke  { userId, keepCurrent?, reason? }
  static async revokeAllForUser(req: Request): Promise<Response> {
    try {
      const actor = await getUserActor(req);
      return json(await SessionService.revokeAllForUser(actor, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }
}
