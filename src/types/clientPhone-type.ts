import { z } from "zod";
import { PhoneKind } from "@/app/generated/prisma/enums";
import { notEmpty, notEmptyMessage, paginationSchema } from "@/types/common";

// A ClientPhone is one phone number of a client (a client can have several):
//   id        -> autoincrement Int
//   clientId  -> the client who owns it (clients.id); deleting the client deletes its phones
//   phone     -> digits only, country code first ("96170123456"), unique across ALL clients
//   kind      -> mobile, landline, international, unverified
//   isPrimary -> the number to call first. The database does NOT stop two primary numbers
//                for one client, so the repository unsets the old primary when a new one is set
//   label     -> optional name ("Home", "Work", "Wife")
//   createdAt -> set by the database

// ---------- Reusable field rules ----------

// Accepts "+961 70 123 456", "961-70-123456" or "96170123456" and keeps only the digits,
// so the same number is always saved the same way (and the unique check really works).
const phoneClient = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s\-().+]/g, ""))
  .refine((v) => /^\d{6,20}$/.test(v), {
    message: "phone must be 6 to 20 digits, country code first (spaces, dashes and + are removed)",
  });

const labelPhone = z.string().trim().min(1).max(50);
const positiveId = z.coerce.number().int().positive();

// ---------- Schemas (validate with .parse) ----------

// isPrimary not sent -> false (database default)
export const createClientPhone = z
  .object({
    clientId: positiveId,
    phone: phoneClient,
    kind: z.enum(PhoneKind),
    isPrimary: z.boolean().optional(),
    label: labelPhone.nullable().optional(),
  })
  .strict();

// id, clientId and createdAt are never changed through PATCH. Send null to clear the label.
export const updateClientPhone = z
  .object({
    phone: phoneClient,
    kind: z.enum(PhoneKind),
    isPrimary: z.boolean(),
    label: labelPhone.nullable(),
  })
  .partial()
  .strict()
  .refine(notEmpty, notEmptyMessage);

// Query string: ?limit=20&offset=0&clientId=7&kind=mobile
export const listClientPhone = paginationSchema.extend({
  clientId: positiveId.optional(),
  kind: z.enum(PhoneKind).optional(),
});

// Route params: /api/client-phones/:id  (params are strings, so coerce)
export const clientPhoneId = z.object({
  id: positiveId,
});

// ---------- Types ----------

export type CreateClientPhoneInput = z.infer<typeof createClientPhone>;
export type UpdateClientPhoneInput = z.infer<typeof updateClientPhone>;
export type ListClientPhonesQuery = z.infer<typeof listClientPhone>;
export type ClientPhoneId = z.infer<typeof clientPhoneId>;

// What the API returns for a phone number
export type ClientPhoneSummary = {
  id: number;
  clientId: number;
  phone: string;
  kind: PhoneKind;
  isPrimary: boolean;
  label: string | null;
  createdAt: Date;
};
