import { RiderService } from "@/services/rider-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";

// All HTTP handlers for riders live here.
// Next.js finds them through the small files in src/app/api/riders/ that re-export them.
// The full API is described in docs/api/riders.md.
//
// Who may call what:
//   GET (list, one rider) -> ADMIN or DISPATCHER (dispatchers pick a rider for each order)
//   POST / PATCH          -> ADMIN only (payPercent decides what the rider is paid)
// A BUSINESS user never sees riders' phone numbers.

type Ctx = { params: Promise<{ id: string }> };

const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// 401 if not signed in, 403 if signed in as a BUSINESS user
async function requireStaff(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role === "BUSINESS") throw new ForbiddenException("Only admins and dispatchers can see riders.");
}

// 401 if not signed in, 403 if signed in but not an ADMIN
async function requireAdmin(req: Request): Promise<void> {
  const actor = await getUserActor(req);
  if (actor.role !== "ADMIN") throw new ForbiddenException("Only admins can add or change riders.");
}

export class RiderRoute {
  // GET /api/riders?limit=20&offset=0&active=true&search=ali
  static async list(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await RiderService.list(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/riders  { name, phone, language?, payPercent? }
  static async create(req: Request): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await RiderService.create(await req.json()), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/riders/:id
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await RiderService.getById(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/riders/:id  { name?, phone?, active?, language?, payPercent?, seen }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireAdmin(req);
      return json(await RiderService.update(await params, await req.json()));
    } catch (err) {
      return handleError(err);
    }
  }
}
