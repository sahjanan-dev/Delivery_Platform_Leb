import { ZonePriceService } from "@/services/zonePrice-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for zone prices live here.
// Next.js finds them through the small files in src/app/api/zone-prices/ that re-export them.
//
// Who may call what:
//   GET (list, one price)  -> any signed-in user (dispatchers and businesses need prices to quote orders)
//   POST / PATCH / DELETE  -> ADMIN only (prices decide what every order costs)

type Ctx = { params: Promise<{ fromZone: string; toZone: string }> };

const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// 401 if not signed in, 403 if signed in but not an ADMIN
async function requireAdmin(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN") throw new ForbiddenException("Only admins can manage delivery prices.");
}

export class ZonePriceRoute {
  // GET /api/zone-prices?limit=20&offset=0&fromZone=BEI&toZone=MTN
  static async list(req: Request): Promise<Response> {
    try {
      await getUserActor(req);
      return json(await ZonePriceService.list(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/zone-prices  { fromZone, toZone, priceUsd }
  static async create(req: Request): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await ZonePriceService.create(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/zone-prices/:fromZone/:toZone
  static async getByKey(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await getUserActor(req);
      return json(await ZonePriceService.getByKey(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/zone-prices/:fromZone/:toZone  { priceUsd, seen: { priceUsd } }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await ZonePriceService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }

  // DELETE /api/zone-prices/:fromZone/:toZone (204 = deleted, no body)
  static async delete(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      await ZonePriceService.delete(await params);
      return new Response(null, { status: 204 });
    } catch (err) {
      return handleError(err);
    }
  }
}
