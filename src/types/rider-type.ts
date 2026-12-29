import { z } from "zod";
import { Language } from "@/app/generated/prisma/enums";
import { notEmpty, notEmptyMessage, paginationSchema, phoneSchema } from "@/types/common";

// A Rider delivers orders:
//   name       -> what staff and clients see ("Ali")
//   phone      -> saved as digits with the country code first ("96170123456"). Unique: one rider per number
//   active     -> false = left or paused. They keep their history but can't get new orders.
//                 A rider is never deleted: their orders and cash movements point to them.
//   language   -> the language of the rider's page (ar, en, fr)
//   payPercent -> the rider's share of each delivery fee, 0..100. Copied into the order when it is assigned,
//                 so changing it later never changes past orders.
// The Telegram fields come later, with the Telegram bot.

// ---------- Reusable field rules ----------

const name = z.string().trim().min(1).max(100);
// Not coerced: the body is JSON, and z.coerce would turn "" or null into 0 and save a 0% share without an error.
const payPercent = z.number().int().min(0).max(100);

// ---------- Schemas (validate with .parse) ----------

// Body of POST /api/riders
export const createRider = z
  .object({
    name,
    phone: phoneSchema,
    language: z.enum(Language).optional(), // default "ar" (in the database)
    payPercent: payPercent.optional(), // default 80 (in the database)
  })
  .strict();

// Body of PATCH /api/riders/:id. active: false stops a rider; true brings them back.
export const updateRider = z
  .object({
    name,
    phone: phoneSchema,
    active: z.boolean(),
    language: z.enum(Language),
    payPercent,
  })
  .partial()
  .strict()
  .refine(notEmpty, notEmptyMessage);

// Query string: ?limit=20&offset=0&active=true&search=ali
// search looks in the name and the phone number.
export const listRider = paginationSchema.extend({
  active: z.stringbool().optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

// Route params: /api/riders/:id  (params are strings, so coerce)
export const riderId = z.object({
  id: z.coerce.number().int().positive(),
});

// ---------- Types ----------

export type CreateRiderInput = z.infer<typeof createRider>;
export type UpdateRiderInput = z.infer<typeof updateRider>;
export type ListRidersQuery = z.infer<typeof listRider>;
export type RiderId = z.infer<typeof riderId>;

// What the API returns for a rider
export type RiderSummary = {
  id: number;
  name: string;
  phone: string;
  active: boolean;
  language: Language;
  payPercent: number;
  createdAt: Date;
};

// In the list: how many orders the rider has right now (assigned or picked up), so the dispatcher
// can see who is free
export type RiderWithLoad = RiderSummary & { openOrders: number };
