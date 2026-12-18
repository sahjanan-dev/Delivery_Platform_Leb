import { RiderOrderService } from "@/services/riderOrder-service";
import { handleError, json } from "@/exceptions/handle-error";

// All HTTP handlers for the rider's page live here.
// Next.js finds them through the small files in src/app/api/rider-orders/ that re-export them.
// The full API is described in docs/api/rider-order.md.
//
// Who may call what:
//   anyone who has the link. Riders have no account, so there is no getUserActor() here:
//   the secret token in the URL is the key, and it opens only that one order.

type Ctx = { params: Promise<{ token: string }> };

// The answer has the client's phone number and changes with each step, so nobody may keep a copy of it
function noStore(res: Response): Response {
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export class RiderOrderRoute {
  // GET /api/rider-orders/:token
  static async getByToken(_req: Request, { params }: Ctx): Promise<Response> {
    try {
      return noStore(json(await RiderOrderService.getByToken(await params)));
    } catch (err) {
      return noStore(handleError(err));
    }
  }

  // POST /api/rider-orders/:token/status  { status: "picked_up" | "delivered" | "failed", ... }
  static async changeStatus(req: Request, { params }: Ctx): Promise<Response> {
    try {
      return noStore(json(await RiderOrderService.changeStatus(await params, await req.json())));
    } catch (err) {
      return noStore(handleError(err));
    }
  }
}
