import { OrderFormService } from "@/services/orderForm-service";
import { handleError, json } from "@/exceptions/handle-error";

// All HTTP handlers for order forms live here.
// Next.js finds them through the small files in src/app/api/order-forms/ that re-export them.
//
// Who may call what:
//   anyone who has the link. Clients have no account, so there is no getUserActor() here:
//   the secret token in the URL is the key, and it opens only that one form.

type Ctx = { params: Promise<{ token: string }> };

// The answer depends on a secret link and changes once the form is sent, so nobody may keep a copy of it.
function noStore(res: Response): Response {
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export class OrderFormRoute {
  // GET /api/order-forms/:token
  static async getByToken(_req: Request, { params }: Ctx): Promise<Response> {
    try {
      return noStore(json(await OrderFormService.getByToken(await params)));
    } catch (err) {
      return noStore(handleError(err));
    }
  }

  // POST /api/order-forms/:token/price  -> the fee between two pins, before the form is sent. Saves nothing.
  // Not a GET: the pins would be in the URL, and URLs end up in logs.
  static async price(req: Request, { params }: Ctx): Promise<Response> {
    try {
      return noStore(json(await OrderFormService.getPrice(await params, await req.json())));
    } catch (err) {
      return noStore(handleError(err));
    }
  }

  // POST /api/order-forms/:token/submit  -> 201 with the quote
  static async submit(req: Request, { params }: Ctx): Promise<Response> {
    try {
      return noStore(json(await OrderFormService.submit(await params, await req.json()), 201));
    } catch (err) {
      return noStore(handleError(err));
    }
  }
}
