import { AreaService } from "@/services/area-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for areas live here.
// Next.js finds them through the small files in src/app/api/areas/ that re-export them.
//
// Who may call what:
//   GET (list, one area, nearest)  -> any signed-in user (dispatchers and businesses pick areas for addresses and orders)
//   POST / PATCH / DELETE          -> ADMIN only (areas are shared reference data for every order)

type Ctx = { params: Promise<{ id: string }> };

const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// 401 if not signed in, 403 if signed in but not an ADMIN
async function requireAdmin(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN") throw new ForbiddenException("Only admins can manage areas.");
}

export class AreaRoute {
  // GET /api/areas?limit=20&offset=0&centroid=true
  static async list(req: Request): Promise<Response> {
    try {
      await getUserActor(req);
      return json(await AreaService.list(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/areas/nearest?lat=33.8938&lng=35.5018&limit=5
  static async nearest(req: Request): Promise<Response> {
    try {
      await getUserActor(req);
      return json(await AreaService.nearest(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/areas  { name, district, governorate, zone?, centroid: GeoJSON Point }
  static async create(req: Request): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await AreaService.create(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/areas/:id?centroid=true
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await getUserActor(req);
      return json(await AreaService.getById(await params, queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/areas/:id  { name?, district?, governorate?, zone? (null = remove), centroid? }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await AreaService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/areas/:id (204 = deleted, no body; addresses and orders in it keep existing with no area)
  static async delete(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      await AreaService.delete(await params);
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleError(err);
    }
  }
}
