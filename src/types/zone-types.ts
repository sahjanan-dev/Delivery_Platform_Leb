import { z } from "zod";
import { notEmpty, notEmptyMessage, paginationSchema } from "@/types/common";

// A Zone is a delivery area drawn on the map:
//   code -> short id used everywhere else (zone_prices, addresses.zone, orders.pickup_zone / dropoff_zone)
//   name -> what people see ("Beirut - Hamra")
//   geom -> the shape, stored in PostGIS as geometry(MultiPolygon, 4326)
// Prisma can't read or write geom (it is "Unsupported"), so the API sends and receives it as GeoJSON
// and the repository converts it with PostGIS functions.

// ---------- Reusable field rules ----------

// The code is the primary key and other tables point to it, so it never changes after creation.
const codeSchema = z
  .string()
  .trim()
  .min(1, "code is required")
  .max(32)
  .regex(/^[A-Za-z0-9_-]+$/, "code may only contain letters, numbers, - and _");

const nameSchema = z.string().trim().min(1, "name is required").max(120);

// GeoJSON position: [lng, lat] (GeoJSON puts longitude first)
const positionSchema = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);

// A ring is closed: at least 4 points and the last one equals the first
const ringSchema = z
  .array(positionSchema)
  .min(4, "a ring needs at least 4 points")
  .refine((r) => r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1], {
    message: "a ring must end at the point where it starts",
  });

const polygonCoordinates = z.array(ringSchema).min(1);

// Polygon or MultiPolygon; a Polygon is stored as a MultiPolygon with one part (ST_Multi)
export const zoneGeometrySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Polygon"), coordinates: polygonCoordinates }).strict(),
  z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(polygonCoordinates).min(1) }).strict(),
]);

// ---------- Schemas (validate with .parse) ----------

export const createZoneSchema = z
  .object({
    code: codeSchema,
    name: nameSchema,
    geometry: zoneGeometrySchema,
  })
  .strict();

// code never changes; the name and/or the shape can.
export const updateZoneSchema = z
  .object({
    name: nameSchema,
    geometry: zoneGeometrySchema,
  })
  .partial()
  .strict()
  .refine(notEmpty, notEmptyMessage);

// Query string: ?limit=20&offset=0&geometry=true
// geometry=true also returns each zone's shape (can be large, so it is off by default)
export const listZonesSchema = paginationSchema.extend({
  geometry: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

// Query string: ?geometry=true  (GET /api/zones/:code)
export const zoneGeometryFlagSchema = listZonesSchema.pick({ geometry: true });

// Query string: ?lat=33.89&lng=35.50  -> which zone is this point in?
export const zoneLookupSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

// Route params: /api/zones/:code
export const zoneCodeSchema = z.object({
  code: codeSchema,
});

// ---------- Types ----------

export type ZoneGeometry = z.infer<typeof zoneGeometrySchema>;
export type CreateZoneInput = z.infer<typeof createZoneSchema>;
export type UpdateZoneInput = z.infer<typeof updateZoneSchema>;
export type ListZonesQuery = z.infer<typeof listZonesSchema>;
export type ZoneLookup = z.infer<typeof zoneLookupSchema>;
export type ZoneCode = z.infer<typeof zoneCodeSchema>;

// What the API returns for a zone
export type ZoneSummary = {
  code: string;
  name: string;
};

// With the shape as GeoJSON (always a MultiPolygon, as stored)
export type ZoneWithGeometry = ZoneSummary & {
  geometry: { type: "MultiPolygon"; coordinates: number[][][][] };
};
