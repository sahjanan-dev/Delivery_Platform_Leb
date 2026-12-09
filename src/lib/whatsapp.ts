import "dotenv/config";
import { createHmac, timingSafeEqual } from "node:crypto";

// Talks to the WhatsApp Cloud API (Meta Graph API).
// Needs in .env:
//   WHATSAPP_ACCESS_TOKEN     -> token of the system user / app (Bearer)
//   WHATSAPP_PHONE_NUMBER_ID  -> id of OUR business number (not the number itself)
//   WHATSAPP_APP_SECRET       -> app secret, used to check the webhook signature
//   WHATSAPP_VERIFY_TOKEN     -> any string you choose; typed again in Meta's webhook setup
//   WHATSAPP_API_VERSION      -> optional, Graph API version (default below)

const API_VERSION = process.env.WHATSAPP_API_VERSION ?? "v23.0";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set in .env`);
  return value;
}

// Meta signs every webhook POST: header X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(rawBody, appSecret).
// The raw body must be used as received: parsing and re-stringifying the JSON changes the bytes.
export function isValidSignature(rawBody: string, header: string | null): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", requireEnv("WHATSAPP_APP_SECRET")).update(rawBody, "utf8").digest();
  const received = Buffer.from(header.slice(7), "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

// Meta's webhook setup calls GET ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
// and expects the challenge back as plain text.
export function verifyChallenge(params: URLSearchParams): string | null {
  const ok =
    params.get("hub.mode") === "subscribe" &&
    params.get("hub.verify_token") === requireEnv("WHATSAPP_VERIFY_TOKEN");
  return ok ? params.get("hub.challenge") : null;
}

export type SentMessage = { wamid: string; payload: Record<string, unknown> };

// Sends a plain text message. Free-form text is only allowed within 24 hours of the
// client's last message, which is always the case when we answer one.
export async function sendText(to: string, body: string): Promise<SentMessage> {
  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: { body },
  };
  const res = await fetch(
    `https://graph.facebook.com/${API_VERSION}/${requireEnv("WHATSAPP_PHONE_NUMBER_ID")}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${requireEnv("WHATSAPP_ACCESS_TOKEN")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  const data = (await res.json().catch(() => null)) as { messages?: { id: string }[] } | null;
  if (!res.ok || !data?.messages?.[0]?.id) {
    throw new Error(`WhatsApp send failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return { wamid: data.messages[0].id, payload };
}
