import { z } from "zod";
import { ParcelSize, type ClientStatus, type Language, type OrderStatus, type ServiceType } from "@/app/generated/prisma/enums";
import { phoneSchema } from "@/types/common";

// An OrderForm is the private link the bot sends on WhatsApp ("Fill in the order"):
//   clientId    -> the client who got the link (clients.id)
//   service     -> "package" (Send a package) or "errand" (Buy & bring)
//   language    -> language of the page
//   tokenHash   -> SHA-256 of the secret token in the link, never the token itself
//   expiresAt   -> after this the link no longer works
//   submittedAt -> null until the client sends the form; a form is sent only once
// What the client fills in is not saved here: it becomes an Order with the status "quote".
// The full API is described in docs/api/order-form.md.

// ---------- Reusable field rules ----------

const textField = z.string().trim().min(1).max(100); // building, floor, apartment, landmark, recipientName
const longTextField = z.string().trim().min(1).max(500); // details, items, notes

// A point on the map, with optional text to help the rider find the door. A client who can't use the map writes the
// address in details instead: without a point there is no zone, so our staff set the fee.
// lat and lng are plain numbers because orders stores them as Float (addresses uses Decimal).
const place = z
  .object({
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    building: textField.optional(),
    floor: textField.optional(),
    apartment: textField.optional(),
    landmark: textField.optional(),
    details: longTextField.optional(),
  })
  .strict()
  .refine((p) => (p.lat === undefined) === (p.lng === undefined), {
    message: "lat and lng must be sent together",
    path: ["lat"],
  })
  .refine((p) => p.lat !== undefined || p.details !== undefined, {
    message: "Send a point (lat and lng), or write the address in details",
    path: ["details"],
  });

// The fields both services share.
// The price, the zones and the client are never accepted from the page: the server works them out.
const baseForm = z
  .object({
    pickup: place, // for an errand: the shop
    dropoff: place,
    size: z.enum(ParcelSize).optional(),
    items: longTextField.optional(),
    recipientName: textField.optional(),
    recipientPhone: phoneSchema.optional(),
    notes: longTextField.optional(),
  })
  .strict();

// ---------- Schemas (validate with .parse) ----------

// Route params: /api/order-forms/:token
// Only checked loosely: a token that matches no form is a 404, whatever it looks like.
export const orderFormToken = z.object({
  token: z.string().min(1).max(100),
});

// Body of POST /api/order-forms/:token/price: the two pins
const pin = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict();
export const orderFormPins = z.object({ pickup: pin, dropoff: pin }).strict();

// Body of POST /api/order-forms/:token/submit
// The rules depend on the service, which is saved on the form (the page does not send it):
//   submitOrderForm[form.service].parse(body)
export const submitOrderForm = {
  package: baseForm.extend({ size: z.enum(ParcelSize) }), // size is required
  errand: baseForm.extend({ items: longTextField }), // what to buy is required
} satisfies Record<ServiceType, z.ZodType>;

// ---------- Types ----------

export type OrderFormToken = z.infer<typeof orderFormToken>;
export type OrderFormPlace = z.infer<typeof place>;

// What the client filled in, after validation
export type SubmitPackageInput = z.infer<typeof submitOrderForm.package>;
export type SubmitErrandInput = z.infer<typeof submitOrderForm.errand>;
export type SubmitOrderFormInput = SubmitPackageInput | SubmitErrandInput;

// A form as saved in the database (used inside the server, never sent to the page)
export type OrderFormSummary = {
  id: number;
  clientId: number;
  service: ServiceType;
  language: Language;
  createdAt: Date;
  expiresAt: Date;
  submittedAt: Date | null;
};

// With the client the link was sent to: their name for the page, their status
// because a blocked or inactive client can't order, and their waId to send them the quote
export type OrderFormWithClient = OrderFormSummary & {
  client: { waId: string; name: string | null; profileName: string | null; status: ClientStatus };
};

// GET /api/order-forms/:token -> what the page needs to show the form.
// The client's phone number and id are left out on purpose.
export type OrderFormView = {
  service: ServiceType;
  language: Language;
  clientName: string | null;
  expiresAt: Date;
};

// POST /api/order-forms/:token/price -> the fee shown before sending. null when our staff must set it.
export type OrderFormPrice = { priceUsd: string | null };

// POST /api/order-forms/:token/submit -> the price we offer.
// priceUsd is a string ("3.00"), like in zone prices, or null when our staff must set the fee:
// the client then gets the price later on WhatsApp.
// quoteSent is false when the order was saved but the WhatsApp message could not be sent.
export type OrderFormQuote = {
  orderId: number;
  status: Extract<OrderStatus, "quote">;
  service: ServiceType;
  size: ParcelSize | null;
  pickupArea: string | null;
  dropoffArea: string | null;
  priceUsd: string | null;
  quoteSent: boolean;
};

// What OrderFormService.createLink() returns: the link the bot sends to the client
export type OrderFormLink = {
  url: string;
  expiresAt: Date;
};
