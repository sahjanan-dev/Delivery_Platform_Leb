import { ClientService } from "@/services/client-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for clients live here.
// Next.js finds them through the small files in src/app/api/clients/ that re-export them.
//
// Who may call what:
//   list, get, create, update, confirm-name -> ADMIN or DISPATCHER. Clients are personal data,
//                                              and a BUSINESS user must not browse every client.
//   erase, delete                           -> ADMIN only (they remove personal data for good)

type Ctx = { params: Promise<{ id: string }> };
type WaCtx = { params: Promise<{ waId: string }> };

const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// 401 if not signed in, 403 if signed in as a BUSINESS user
async function requireStaff(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN" && actor.role !== "DISPATCHER") {
    throw new ForbiddenException("Only admins and dispatchers can manage clients.");
  }
}

// 401 if not signed in, 403 if signed in as anyone but an ADMIN
async function requireAdmin(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN") {
    throw new ForbiddenException("Only admins can erase or delete a client.");
  }
}

export class ClientRoute {
  // GET /api/clients?limit=20&offset=0&status=active&source=whatsapp&areaId=3&search=ali&includeErased=false
  static async list(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientService.list(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/clients  { waId, name?, profileName?, source?, notes?, title?, gender?, language?, status?,
  //                      areaId?, preferredTime?, preferredPayment?, marketingConsent? }
  static async create(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientService.create(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/clients/:id  (with the client's phone numbers)
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientService.getById(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/clients/by-wa/:waId  (who is writing to us on WhatsApp?)
  static async getByWaId(req: Request, { params }: WaCtx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientService.getByWaId(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/clients/:id  { any field except waId; null = clear it }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/clients/:id/confirm-name  (no body)
  static async confirmName(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await ClientService.confirmName(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/clients/:id/erase  (no body; removes personal data, phones and addresses, keeps the row)
  static async erase(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await ClientService.erase(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/clients/:id (204 = deleted, no body; 409 if the client has orders -> erase instead)
  static async delete(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      await ClientService.delete(await params);
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleError(err);
    }
  }
}
