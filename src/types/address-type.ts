import { z } from "zod";
import { notEmpty, notEmptyMessage, paginationSchema } from "@/types/common";
import { zoneCodeSchema } from "@/types/zone-types";

// An Address is a place a client saved for pickups / dropoffs:
//   id         -> autoincrement Int
//   clientId   -> the client who owns it (clients.id); deleting the client deletes its addresses
//   label      -> optional name the client gives it ("Home", "Work")
//   lat, lng   -> optional exact point, Decimal(9, 6) (about 10 cm precision)
//   zone       -> optional zone code (zones.code), a real relation, so the database checks it exists
//   areaId     -> optional area (areas.id), also a real relation
//   building, floor, apartment, landmark, details -> free text to help the driver find the door
//   createdAt  -> set by the database
//   lastUsedAt -> set by the database, then moved forward each time an order uses the address
// lat and lng go together: send both or neither.

// ---------- Reusable field rules ----------

const labelAddress = z.string().trim().min(1).max(50);
const textAddress = z.string().trim().min(1).max(100); // building, floor, apartment, landmark
const detailsAddress = z.string().trim().min(1).max(500);

// Same rules as Zone.code, so a code that is valid for a zone is valid here
const zoneCode = zoneCodeSchema.shape.code;

const positiveId = z.coerce.number().int().positive();

// Decimal(9, 6): accept 33.8938 or "33.893800", at most 6 decimals.
// Kept as a string so no float rounding happens before it reaches Prisma's Decimal.
const coordinate = (name: string, max: number) =>
  z
    .union([z.number(), z.string().trim()])
    .transform((v) => String(v))
    .refine((v) => /^-?\d+(\.\d{1,6})?$/.test(v), {
      message: `${name} must be a number with at most 6 decimals`,
    })
    .refine((v) => Math.abs(Number(v)) <= max, { message: `${name} must be between -${max} and ${max}` });

const latAddress = coordinate("lat", 90);
const lngAddress = coordinate("lng", 180);

// lat and lng must be sent together, and both be a value or both be null:
//   neither sent            -> ok (the point is not touched)
//   both values             -> ok (sets the point)
//   both null               -> ok (clears the point)
//   only one sent, or one value + one null -> refused (would leave half a point)
const latLngTogether = (data: { lat?: unknown; lng?: unknown }) => {
  const hasLat = data.lat !== undefined;
  const hasLng = data.lng !== undefined;

  if (hasLat !== hasLng) return false; // lat without lng, or lng without lat
  if (!hasLat) return true; // neither sent
  return (data.lat === null) === (data.lng === null); // both values, or both null
};
const latLngTogetherMessage = {
  message: "lat and lng must be sent together, both as numbers or both as null",
  path: ["lat"],
};

// ---------- Schemas (validate with .parse) ----------

export const createAddress = z
  .object({
    clientId: positiveId,
    label: labelAddress.nullable().optional(),
    lat: latAddress.nullable().optional(),
    lng: lngAddress.nullable().optional(),
    zone: zoneCode.nullable().optional(),
    areaId: positiveId.nullable().optional(),
    building: textAddress.nullable().optional(),
    floor: textAddress.nullable().optional(),
    apartment: textAddress.nullable().optional(),
    landmark: textAddress.nullable().optional(),
    details: detailsAddress.nullable().optional(),
  })
  .strict()
  .refine(latLngTogether, latLngTogetherMessage);

// id and clientId never change (an address does not move to another client); everything else can.
// Send null to clear a field. lat: null with lng: null removes the point.
export const updateAddress = z
  .object({
    label: labelAddress.nullable(),
    lat: latAddress.nullable(),
    lng: lngAddress.nullable(),
    zone: zoneCode.nullable(),
    areaId: positiveId.nullable(),
    building: textAddress.nullable(),
    floor: textAddress.nullable(),
    apartment: textAddress.nullable(),
    landmark: textAddress.nullable(),
    details: detailsAddress.nullable(),
  })
  .partial()
  .strict()
  .refine(notEmpty, notEmptyMessage)
  .refine(latLngTogether, latLngTogetherMessage);

// Query string: ?limit=20&offset=0&clientId=7&zone=BEI&areaId=3
// All filters optional. Results come most recently used first.
export const listAddress = paginationSchema.extend({
  clientId: positiveId.optional(),
  zone: zoneCode.optional(),
  areaId: positiveId.optional(),
});

// Route params: /api/addresses/:id  (params are strings, so coerce)
export const addressId = z.object({
  id: positiveId,
});

// ---------- Types ----------

export type CreateAddressInput = z.infer<typeof createAddress>;
export type UpdateAddressInput = z.infer<typeof updateAddress>;
export type ListAddressesQuery = z.infer<typeof listAddress>;
export type AddressId = z.infer<typeof addressId>;

// What the API returns for an address.
// lat / lng are strings ("33.893800"): Prisma returns a Decimal, and sending it as text keeps it exact.
export type AddressSummary = {
  id: number;
  clientId: number;
  label: string | null;
  lat: string | null;
  lng: string | null;
  zone: string | null;
  areaId: number | null;
  building: string | null;
  floor: string | null;
  apartment: string | null;
  landmark: string | null;
  details: string | null;
  createdAt: Date;
  lastUsedAt: Date;
};

// With the area and zone names, for screens that show "Home - Hamra, Beirut"
export type AddressWithPlace = AddressSummary & {
  area: { id: number; name: string; district: string; governorate: string } | null;
  zoneRef: { code: string; name: string } | null;
};
