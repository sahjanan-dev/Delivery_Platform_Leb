import "dotenv/config";
import { createHmac, timingSafeEqual } from "node:crypto";

// Talks to the WhatsApp Cloud API (Meta Graph API).
// Needs in .env:
//   WHATSAPP_ACCESS_TOKEN     -> token of the system user / app (Bearer)
//   WHATSAPP_PHONE_NUMBER_ID  -> id of OUR business number (not the number itself)
//   WHATSAPP_APP_SECRET       -> app secret, used to check the webhook signature
//   WHATSAPP_VERIFY_TOKEN     -> any string you choose; typed again in Meta's webhook setup
//   WHATSAPP_API_VERSION      -> optional, Graph API version (default below)
//   WHATSAPP_API_URL          -> never set it yourself: "npm run chat" uses it to get the messages instead of Meta

const API_VERSION = process.env.WHATSAPP_API_VERSION ?? "v23.0";
const API_URL = process.env.WHATSAPP_API_URL || "https://graph.facebook.com";

// The rider and our staff wait for the client's message to leave, so a silent Meta must not block them
const SEND_TIMEOUT_MS = 10_000;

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

// Every message we send goes through here. `message` is the part that changes with the kind of
// message (type + its content); the address, the token and the error handling are the same for all.
// Free-form messages are only allowed within 24 hours of the client's last message,
// which is always the case when we answer one.
async function send(to: string, message: Record<string, unknown>): Promise<SentMessage> {
  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    ...message,
  };
  const res = await fetch(
    `${API_URL}/${API_VERSION}/${requireEnv("WHATSAPP_PHONE_NUMBER_ID")}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${requireEnv("WHATSAPP_ACCESS_TOKEN")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    },
  );
  const data = (await res.json().catch(() => null)) as { messages?: { id: string }[] } | null;
  if (!res.ok || !data?.messages?.[0]?.id) {
    throw new Error(`WhatsApp send failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return { wamid: data.messages[0].id, payload };
}

// Sends a plain text message.
export async function sendText(to: string, body: string): Promise<SentMessage> {
  return send(to, { type: "text", text: { body } });
}

// id    -> comes back in the webhook when the client taps the button (never shown to the client)
// title -> what the client sees: 20 characters at most
export type ReplyButton = { id: string; title: string };

// Sends a text with 1 to 3 buttons under it (WhatsApp's limit). Example:
//   sendButtons(waId, "What can we do for you?", [{ id: "send_package", title: "Send a package" }])
export async function sendButtons(to: string, body: string, buttons: ReplyButton[]): Promise<SentMessage> {
  if (buttons.length < 1 || buttons.length > 3) {
    throw new Error(`WhatsApp allows 1 to 3 buttons, got ${buttons.length}`);
  }
  return send(to, {
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: body },
      action: { buttons: buttons.map(({ id, title }) => ({ type: "reply", reply: { id, title } })) },
    },
  });
}

// Sends a text with one button that opens a web page (title: 20 characters at most).
// WhatsApp does not tell us when the client taps it: the page itself must call our server.
export async function sendLinkButton(to: string, body: string, title: string, url: string): Promise<SentMessage> {
  return send(to, {
    type: "interactive",
    interactive: {
      type: "cta_url",
      body: { text: body },
      action: { name: "cta_url", parameters: { display_text: title, url } },
    },
  });
}

const FILE_TIMEOUT_MS = 60_000; // a video can have 16 MB

// A file the client sent. The webhook gives only its id: Meta answers the id with an address that works 5 minutes,
// and both calls need our token. null -> Meta does not have it any more (it keeps them for 7 days).
// The body is not read here, so a big file never fills our memory.
export async function downloadMedia(mediaId: string): Promise<{ file: Response; mimeType: string } | null> {
  const headers = { Authorization: `Bearer ${requireEnv("WHATSAPP_ACCESS_TOKEN")}` };
  const signal = AbortSignal.timeout(FILE_TIMEOUT_MS);
  const gone = (res: Response) => res.status === 400 || res.status === 404; // Meta answers 400 for an id it does not know

  const info = await fetch(`${API_URL}/${API_VERSION}/${encodeURIComponent(mediaId)}`, { headers, signal });
  if (gone(info)) return null;
  const data = (await info.json().catch(() => null)) as { url?: string; mime_type?: string } | null;
  if (!info.ok || !data?.url) throw new Error(`WhatsApp media ${mediaId} failed (${info.status})`);

  // Our token goes only over https (or to the test chat on this computer)
  const url = new URL(data.url);
  if (url.protocol !== "https:" && url.origin !== new URL(API_URL).origin) {
    throw new Error(`WhatsApp media ${mediaId} has an address we don't trust`);
  }
  const file = await fetch(url, { headers, signal });
  if (gone(file)) return null;
  if (!file.ok) throw new Error(`WhatsApp media ${mediaId} download failed (${file.status})`);
  return { file, mimeType: data.mime_type ?? file.headers.get("content-type") ?? "" };
}
