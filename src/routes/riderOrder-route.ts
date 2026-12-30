import { RiderOrderService } from "@/services/riderOrder-service";
import { BadRequestException } from "@/exceptions/bad-request-exception";
import { handleError, json } from "@/exceptions/handle-error";
import { MAX_PHOTO_BYTES } from "@/types/proof-type";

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

// Anyone can call this URL, so the body is counted while it arrives and dropped when it is too big
async function readLimited(req: Request, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new BadRequestException("This photo is too big.", "PHOTO_TOO_BIG");
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

// Two kinds of body:
//   JSON                -> the step alone ("picked_up")
//   multipart/form-data -> "step" (the same JSON, as a text) and "photo" (a JPEG), for "delivered" and "failed"
async function readStep(req: Request): Promise<{ step: unknown; photo: Uint8Array | null }> {
  const type = req.headers.get("content-type") ?? "";
  const body = new Response(await readLimited(req, MAX_PHOTO_BYTES + 20_000), { headers: { "Content-Type": type } });
  if (!type.startsWith("multipart/form-data")) return { step: await body.json(), photo: null };
  let form: FormData;
  try {
    form = await body.formData();
  } catch {
    throw new BadRequestException("The form could not be read.");
  }
  const photo = form.get("photo");
  return {
    step: JSON.parse(String(form.get("step"))),
    photo: photo instanceof File ? new Uint8Array(await photo.arrayBuffer()) : null,
  };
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

  // POST /api/rider-orders/:token/status  { status: "picked_up" | "delivered" | "failed", ... } + the photo
  static async changeStatus(req: Request, { params }: Ctx): Promise<Response> {
    try {
      const { step, photo } = await readStep(req);
      const userAgent = req.headers.get("user-agent");
      return noStore(json(await RiderOrderService.changeStatus(await params, step, photo, userAgent)));
    } catch (err) {
      return noStore(handleError(err));
    }
  }
}
