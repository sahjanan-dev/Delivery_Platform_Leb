import { ClientPhoneService } from "@/services/clientPhone-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for client phone numbers live here.
// Next.js finds them through the small files in src/app/api/client-phones/ that re-export them.
//
// Who may call what:
//   everything -> ADMIN or DISPATCHER. Phone numbers are clients' personal data,
//                 and a BUSINESS user must not browse every client's numbers.

type Ctx = { params: Promise<{ id: string }> };

const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// 401 if not signed in, 403 if signed in as a BUSINESS user
async function requireStaff(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN" && actor.role !== "DISPATCHER") {
    throw new ForbiddenException("Only admins and dispatchers can manage client phone numbers.");
  }
}

export class ClientPhoneRoute {
  // GET /api/client-phones?limit=20&offset=0&clientId=7&kind=mobile
  static async list(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientPhoneService.list(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/client-phones  { clientId, phone, kind, isPrimary?, label? }
  static async create(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientPhoneService.create(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/client-phones/:id
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientPhoneService.getById(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/client-phones/:id  { phone?, kind?, isPrimary? (true only), label? (null = clear it) }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientPhoneService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/client-phones/:id/set-primary  (no body)
  static async setPrimary(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientPhoneService.setPrimary(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/client-phones/:id (204 = deleted, no body; a deleted primary is replaced by the oldest number left)
  static async delete(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      await ClientPhoneService.delete(await params);
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleError(err);
    }
  }
}
