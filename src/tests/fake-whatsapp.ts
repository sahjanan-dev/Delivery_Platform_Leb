import { randomUUID } from "node:crypto";

// For the tests that move an order but don't look at the messages: the client's messages go nowhere.
// Without it, a .env with a real token would send them to Meta.
export function fakeWhatsapp(): void {
  Object.assign(process.env, { WHATSAPP_ACCESS_TOKEN: "test-token", WHATSAPP_PHONE_NUMBER_ID: "test-number-id" });
  globalThis.fetch = async () => Response.json({ messages: [{ id: `wamid.test-${randomUUID()}` }] });
}
