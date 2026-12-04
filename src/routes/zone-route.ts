import { ZoneService } from "@/services/zone-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for zones live here.
// Next.js finds them through the small files in src/app/api/zones/ that re-export them.
//
// Who may call what:
//   GET (list, one zone, lookup)  -> any signed-in user (dispatchers and businesses need zones for orders)
//   POST / PATCH / DELETE         -> ADMIN only (zones decide prices for every order)

type Ctx = { params: Promise<{ code: string }> };

const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// 401 if not signed in, 403 if signed in but not an ADMIN
async function requireAdmin(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN") throw new ForbiddenException("Only admins can manage zones.");
}

export class ZoneRoute {
  // GET /api/zones?limit=20&offset=0&geometry=true
  static async list(req: Request): Promise<Response> {
    try {
      await getUserActor(req);
      return json(await ZoneService.list(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/zones/lookup?lat=33.8938&lng=35.5018
  static async lookup(req: Request): Promise<Response> {
    try {
      await getUserActor(req);
      return json(await ZoneService.lookup(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/zones  { code, name, geometry: GeoJSON Polygon | MultiPolygon }
  static async create(req: Request): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await ZoneService.create(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/zones/:code?geometry=true
  static async getByCode(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await getUserActor(req);
      return json(await ZoneService.getByCode(await params, queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/zones/:code  { name?, geometry? }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await ZoneService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/zones/:code (204 = deleted, no body; 409 = the zone still has prices)
  static async delete(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      await ZoneService.delete(await params);
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleError(err);
    }
  }
}
