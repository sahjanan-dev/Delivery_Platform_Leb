import { z } from "zod";

// The parts of a WhatsApp Cloud API webhook we read. Meta sends many more fields;
// .loose() keeps unknown keys instead of failing, so a new field from Meta never breaks the webhook.
//
// {
//   "object": "whatsapp_business_account",
//   "entry": [{ "changes": [{ "field": "messages", "value": {
//       "contacts": [{ "wa_id": "96170123456", "profile": { "name": "Ali" } }],
//       "messages": [{ "id": "wamid.XXX", "from": "96170123456", "type": "text", "text": { "body": "hi" } }],
//       "statuses": [...]   // delivery receipts for messages we sent (ignored for now)
//   } }] }]
// }

const contact = z
  .object({
    wa_id: z.string(),
    profile: z.object({ name: z.string().optional() }).loose().optional(),
  })
  .loose();

const message = z
  .object({
    id: z.string(), // wamid, unique per message: used to ignore Meta's retries
    from: z.string(), // the sender's wa_id
    type: z.string(), // text, image, location, interactive, ...
    text: z.object({ body: z.string() }).loose().optional(),
    // Sent when the client taps one of our reply buttons. id is the one we gave to sendButtons().
    interactive: z
      .object({
        button_reply: z.object({ id: z.string(), title: z.string() }).loose().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

const changeValue = z
  .object({
    contacts: z.array(contact).optional(),
    messages: z.array(message).optional(),
  })
  .loose();

export const webhookPayload = z
  .object({
    object: z.string(),
    entry: z.array(
      z
        .object({
          changes: z.array(z.object({ field: z.string(), value: changeValue }).loose()),
        })
        .loose(),
    ),
  })
  .loose();

export type WebhookPayload = z.infer<typeof webhookPayload>;
export type WaContact = z.infer<typeof contact>;
export type WaInboundMessage = z.infer<typeof message>;
