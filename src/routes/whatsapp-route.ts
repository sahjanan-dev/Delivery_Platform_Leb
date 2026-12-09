import { WhatsappService } from "@/services/whatsapp-service";
import { isValidSignature, verifyChallenge } from "@/lib/whatsapp";
import { handleError, json } from "@/exceptions/handle-error";

// The WhatsApp Cloud API webhook. Meta calls it, not a signed-in user, so there is no
// getUserActor() here: GET is protected by the verify token, POST by the X-Hub-Signature-256 header.
//
// Meta retries a POST that does not answer 200 (for up to 7 days), so:
//   - a bad signature or a payload we don't understand -> 4xx (retrying won't help, Meta stops)
//   - a crash while handling (database down, send failed) -> 500, Meta retries later and
//     wa_messages makes sure the client is not answered twice.

export class WhatsappRoute {
  // GET /api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
  static async verify(req: Request): Promise<Response> {
    try {
      const challenge = verifyChallenge(new URL(req.url).searchParams);
      if (challenge === null) return new Response("Forbidden", { status: 403 });
      return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
    } catch (err) {
      return handleError(err);
    }
  }

  // POST /api/whatsapp/webhook  (messages and delivery statuses from Meta)
  static async receive(req: Request): Promise<Response> {
    try {
      const rawBody = await req.text(); // the signature is computed on the exact bytes
      if (!isValidSignature(rawBody, req.headers.get("x-hub-signature-256"))) {
        return json({ error: { code: "BAD_SIGNATURE", message: "Invalid webhook signature" } }, 401);
      }
      await WhatsappService.handleWebhook(JSON.parse(rawBody));
      return json({ ok: true });
    } catch (err) {
      return handleError(err);
    }
  }
}
