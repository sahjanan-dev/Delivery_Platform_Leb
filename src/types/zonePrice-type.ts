import { z } from "zod";
import { paginationSchema } from "@/types/common";
import { zoneCodeSchema } from "@/types/zone-types";

// A ZonePrice is the delivery fee (in USD) for going from one zone to another:
//   fromZone -> code of the pickup zone   (zones.code)
//   toZone   -> code of the dropoff zone  (zones.code)
//   priceUsd -> Decimal(8, 2), so 0.00 .. 999999.99
// The pair (fromZone, toZone) is the primary key. Prices are directional: A -> B and B -> A are
// two separate rows and may differ. fromZone may equal toZone (delivery inside one zone).

// ---------- Reusable field rules ----------

// Same rules as Zone.code, so a code that is valid for a zone is valid here.
const zoneCode = zoneCodeSchema.shape.code;

// Accept 3, 3.5 or "3.50". Kept as a string so no float rounding happens before it reaches Prisma's Decimal.
const MAX_PRICE = 999999.99; // Decimal(8, 2)
const priceUsdSchema = z
  .union([z.number(), z.string().trim()])
  .transform((v) => String(v))
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), {
    message: "priceUsd must be a non-negative amount with at most 2 decimals",
  })
  .refine((v) => Number(v) <= MAX_PRICE, { message: `priceUsd must be at most ${MAX_PRICE}` });

// ---------- Schemas (validate with .parse) ----------

export const createZonePriceSchema = z
  .object({
    fromZone: zoneCode,
    toZone: zoneCode,
    priceUsd: priceUsdSchema,
  })
  .strict();

// fromZone and toZone are the key and never change; only the price can.
// seen: the price as the admin's screen showed it. If another admin changed it meanwhile, nothing is saved.
export const updateZonePriceSchema = z
  .object({
    priceUsd: priceUsdSchema,
    seen: z.object({ priceUsd: priceUsdSchema }).strict(),
  })
  .strict();

// Query string: ?limit=20&offset=0&fromZone=BEI&toZone=MTN
// Both filters are optional: fromZone alone lists every price leaving a zone, toZone alone every price arriving.
export const listZonePricesSchema = paginationSchema.extend({
  fromZone: zoneCode.optional(),
  toZone: zoneCode.optional(),
});

// Route params: /api/zone-prices/:fromZone/:toZone
// Also used as the query for a price lookup: ?fromZone=BEI&toZone=MTN
export const zonePriceKeySchema = z.object({
  fromZone: zoneCode,
  toZone: zoneCode,
});

// ---------- Types ----------

export type CreateZonePriceInput = z.infer<typeof createZonePriceSchema>;
export type UpdateZonePriceInput = z.infer<typeof updateZonePriceSchema>;
export type ListZonePricesQuery = z.infer<typeof listZonePricesSchema>;
export type ZonePriceKey = z.infer<typeof zonePriceKeySchema>;

// What the API returns for a zone price.
// priceUsd is a string ("3.50"): Prisma returns a Decimal, and sending it as text keeps it exact.
export type ZonePriceSummary = {
  fromZone: string;
  toZone: string;
  priceUsd: string;
};

// With the names of both zones, for screens that show "Beirut - Hamra -> Jounieh"
export type ZonePriceWithZones = ZonePriceSummary & {
  from: { code: string; name: string };
  to: { code: string; name: string };
};
