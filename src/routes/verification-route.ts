import { VerificationService } from "@/services/verification-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for verifications live here.
// Next.js finds them through the small files in src/app/api/verifications/ that re-export them.
//
// Who may call what:
//   POST /api/verifications/check -> anyone (the user typing or clicking their code)
//   everything else               -> ADMIN only (codes are secrets, so no one else manages them)

type Ctx = { params: Promise<{ id: string }> };

// 401 if not signed in, 403 if signed in but not an ADMIN
async function requireAdmin(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN") throw new ForbiddenException("Only admins can manage verifications.");
}

export class VerificationRoute {
  // GET /api/verifications?limit=20&offset=0
  static async list(req: Request): Promise<Response> {
    try {
      await requireAdmin(req);
      const query = Object.fromEntries(new URL(req.url).searchParams);
      return json(await VerificationService.list(query));
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/verifications/by-identifier?identifier=...
  static async listByIdentifier(req: Request): Promise<Response> {
    try {
      await requireAdmin(req);
      const query = Object.fromEntries(new URL(req.url).searchParams);
      return json(await VerificationService.listByIdentifier(query));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/verifications  { identifier, value, expiresAt }
  static async create(req: Request): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await VerificationService.create(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/verifications/check  { identifier, value }
  // Public: no login needed. 204 = code accepted (and used up), 401 = wrong or expired.
  static async check(req: Request): Promise<Response> {
    try {
      await VerificationService.check(await req.json());
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/verifications/:id
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await VerificationService.getById(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/verifications/:id  { value?, expiresAt? }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await VerificationService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/verifications/:id (204 = deleted, no body)
  static async delete(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      await VerificationService.delete(await params);
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleError(err);
    }
  }
}
