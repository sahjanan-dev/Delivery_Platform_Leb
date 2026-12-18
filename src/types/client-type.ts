import { z } from "zod";
import {
  ClientSource,
  ClientStatus,
  DeliveryTime,
  Gender,
  Language,
  PaymentMethod,
  type PhoneKind,
} from "@/app/generated/prisma/enums";
import { normalizePhone } from "@/lib/phone";
import { notEmpty, notEmptyMessage, paginationSchema, phoneSchema } from "@/types/common";

// A Client is a person who orders deliveries, usually reached on WhatsApp:
//   id                 -> autoincrement Int
//   waId               -> WhatsApp id (the phone number WhatsApp gives us), unique
//   name               -> the name we confirmed with the client; profileName is the one shown on WhatsApp
//   source             -> where the client found us
//   status             -> active (default), inactive, do_not_deliver, blocked
//   areaId             -> optional usual area (areas.id). A plain Int column, not a relation,
//                         so the service checks that the area exists
//   preferredTime / preferredPayment / language / gender / title -> optional preferences
//   marketingConsent   -> the client's answer; marketingConsentAt is when it was given
//   nameConfirmedAt    -> when the client confirmed their name
//   erasedAt           -> set when the client's personal data was erased
//   createdAt / updatedAt -> set by the database (updatedAt is moved forward by the repository)

// ---------- Reusable field rules ----------

const nameClient = z.string().trim().min(1).max(120);
const titleClient = z.string().trim().min(1).max(20); // "Mr", "Mrs", "Dr"
const notesClient = z.string().trim().min(1).max(1000);
const positiveId = z.coerce.number().int().positive();

// ---------- Schemas (validate with .parse) ----------

export const createClient = z
  .object({
    // Saved the way WhatsApp writes it: "03 123 456" and "+961 3 123 456" both become "9613123456",
    // so the same person can't be added twice. A foreign number needs its + and country code.
    waId: phoneSchema,
    name: nameClient.nullable().optional(),
    profileName: nameClient.nullable().optional(),
    source: z.enum(ClientSource).nullable().optional(),
    notes: notesClient.nullable().optional(),
    title: titleClient.nullable().optional(),
    gender: z.enum(Gender).nullable().optional(),
    language: z.enum(Language).nullable().optional(),
    status: z.enum(ClientStatus).optional(),
    areaId: positiveId.nullable().optional(),
    preferredTime: z.enum(DeliveryTime).nullable().optional(),
    preferredPayment: z.enum(PaymentMethod).nullable().optional(),
    marketingConsent: z.boolean().nullable().optional(),
  })
  .strict();

// id, waId, createdAt and erasedAt are never changed through PATCH. Send null to clear a field.
export const updateClient = z
  .object({
    name: nameClient.nullable(),
    profileName: nameClient.nullable(),
    source: z.enum(ClientSource).nullable(),
    notes: notesClient.nullable(),
    title: titleClient.nullable(),
    gender: z.enum(Gender).nullable(),
    language: z.enum(Language).nullable(),
    status: z.enum(ClientStatus),
    areaId: positiveId.nullable(),
    preferredTime: z.enum(DeliveryTime).nullable(),
    preferredPayment: z.enum(PaymentMethod).nullable(),
    marketingConsent: z.boolean().nullable(),
  })
  .partial()
  .strict()
  .refine(notEmpty, notEmptyMessage);

// Query string: ?limit=20&offset=0&status=active&source=whatsapp&areaId=3&search=ali
// search matches name, profileName or waId. Erased clients are left out unless includeErased=true.
export const listClient = paginationSchema.extend({
  status: z.enum(ClientStatus).optional(),
  source: z.enum(ClientSource).optional(),
  areaId: positiveId.optional(),
  search: z.string().trim().min(1).max(120).optional(),
  includeErased: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .default(false),
});

// Route params: /api/clients/:id  (params are strings, so coerce)
export const clientId = z.object({
  id: positiveId,
});

// Route params: /api/clients/by-wa/:waId
// Any way of writing the number finds the client. A saved foreign waId has no +, so when the number is not
// a Lebanese one it is read again as a foreign one ("33612345678" -> "+33612345678").
export const clientWaId = z.object({
  waId: z.string().transform((v, ctx) => {
    const waId = normalizePhone(v) ?? normalizePhone(`+${v.trim()}`);
    if (!waId) {
      ctx.addIssue({ code: "custom", message: "Invalid phone number." });
      return z.NEVER;
    }
    return waId;
  }),
});

// ---------- Types ----------

export type CreateClientInput = z.infer<typeof createClient>;
export type UpdateClientInput = z.infer<typeof updateClient>;
export type ListClientsQuery = z.infer<typeof listClient>;
export type ClientId = z.infer<typeof clientId>;
export type ClientWaId = z.infer<typeof clientWaId>;

// What the API returns for a client
export type ClientSummary = {
  id: number;
  waId: string;
  name: string | null;
  profileName: string | null;
  source: ClientSource | null;
  notes: string | null;
  title: string | null;
  gender: Gender | null;
  language: Language | null;
  status: ClientStatus;
  areaId: number | null;
  preferredTime: DeliveryTime | null;
  preferredPayment: PaymentMethod | null;
  marketingConsent: boolean | null;
  marketingConsentAt: Date | null;
  nameConfirmedAt: Date | null;
  erasedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

// With the phone numbers, for the client's detail screen
export type ClientWithPhones = ClientSummary & {
  clientPhones: {
    id: number;
    phone: string;
    kind: PhoneKind;
    isPrimary: boolean;
    label: string | null;
  }[];
};
