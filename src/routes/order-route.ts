import { OrderService } from "@/services/order-service";
import { ProofService } from "@/services/proof-service";
import { handleError, json } from "@/exceptions/handle-error";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { getUserActor } from "@/lib/get-actor";
import type { StaffActor } from "@/types/actor-types";

// All HTTP handlers for orders live here.
// Next.js finds them through the small files in src/app/api/orders/ that re-export them.
// The full API is described in docs/api/orders.md.
//
// Who may call what:
//   everything -> ADMIN or DISPATCHER. An order has the client's phone number and the rider's pay,
//                 so a BUSINESS user will get their own endpoints with the business module.

type Ctx = { params: Promise<{ id: string }> };

const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// 401 if not signed in, 403 if signed in as a BUSINESS user.
// Returns who it is: every change is saved in the order's history with their id.
async function requireStaff(req: Request): Promise<StaffActor> {
  const actor = await getUserActor(req);
  if (actor.role === "BUSINESS") throw new ForbiddenException("Only admins and dispatchers can manage orders.");
  return actor;
}

export class OrderRoute {
  // GET /api/orders?limit=20&offset=0&status=new&service=package&needsPrice=true&clientId=7&from=..&to=..
  static async list(req: Request): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await OrderService.list(queryOf(req)));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/orders  { clientId, service, pickup, dropoff, size?, items?, priceUsd?, ... }
  static async create(req: Request): Promise<Response> {
    try {
      const actor = await requireStaff(req);
      return json(await OrderService.create(await req.json(), actor), 201);
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/orders/:id  (with its history)
  static async getById(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return json(await OrderService.getById(await params));
    } catch (err) {
      return handleError(err);
    }
  }

  // GET /api/orders/:id/proof  (the photo the rider took at the door, a JPEG)
  static async proof(req: Request, { params }: Ctx): Promise<Response> {
    try {
      await requireStaff(req);
      return new Response(await ProofService.getPhoto(await params), {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "private, no-store", // a client's door: no copy stays after signing out
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (err) {
      return handleError(err);
    }
  }

  // PATCH /api/orders/:id  { any detail; null = clear it }
  static async update(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const actor = await requireStaff(req);
      return json(await OrderService.update(await params, await req.json(), actor));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/orders/:id/price  { priceUsd, seen }  (sends the price to the client)
  static async setPrice(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const actor = await requireStaff(req);
      return json(await OrderService.setPrice(await params, await req.json(), actor));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/orders/:id/status  { status: "new", seen } or { status: "cancelled", cancelReason, cancelNote?, seen } ...
  static async changeStatus(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const actor = await requireStaff(req);
      return json(await OrderService.changeStatus(await params, await req.json(), actor));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/orders/:id/take-back  { seen }  (takes the order back from its rider)
  static async takeBack(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const actor = await requireStaff(req);
      return json(await OrderService.takeBack(await params, await req.json(), actor));
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/orders/:id/retry  { priceUsd, seen }  (tries a failed order again, as a new order)
  static async retry(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const actor = await requireStaff(req);
      return json(await OrderService.retry(await params, await req.json(), actor), 201);
    } catch (err) {
      return handleError(err);
    }
  }
}
