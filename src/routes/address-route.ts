import { AddressService } from "@/services/address-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for addresses live here.
// Next.js finds them through the small files in src/app/api/addresses/ that re-export them.
//
// Who may call what:
//   everything -> ADMIN or DISPATCHER. Addresses are clients' personal data, and a BUSINESS user
//                 must not browse every client's addresses.

type Ctx = { params: Promise<{ id: string }> };

const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// 401 if not signed in, 403 if signed in as a BUSINESS user
async function requireStaff(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN" && actor.role !== "DISPATCHER") {
    throw new ForbiddenException("Only admins and dispatchers can manage client addresses.");
  }
}

export class AddressRoute {
  // GET /api/addresses?limit=20&offset=0&clientId=7&zone=BEI&areaId=3
  static async list(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await AddressService.list(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/addresses  { clientId, label?, lat?, lng?, zone?, areaId?, building?, floor?, apartment?, landmark?, details? }
  static async create(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await AddressService.create(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/addresses/:id
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await AddressService.getById(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/addresses/:id  { any field except clientId; null = clear it }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await AddressService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/addresses/:id (204 = deleted, no body; past orders are not changed)
  static async delete(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      await AddressService.delete(await params);
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleError(err);
    }
  }
}
