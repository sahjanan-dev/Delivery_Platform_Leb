import { z } from "zod";
import { notEmpty, notEmptyMessage, paginationSchema } from "@/types/common";
import { zoneCodeSchema } from "@/types/zone-types";

// An Area is a named place (village / neighbourhood) used to pick addresses and order pickup/dropoff:
//   id          -> autoincrement Int, the key other tables point to (addresses, orders)
//   name        -> unique ("Hamra", "Jounieh - Kaslik")
//   district    -> caza ("Beirut", "Keserwan")
//   governorate -> mohafaza ("Beirut", "Mount Lebanon")
//   zone        -> optional zone code (zones.code) this area belongs to for pricing
//   centroid    -> the area's center point, stored in PostGIS as geometry(Point, 4326)
// Prisma can't read or write centroid (it is "Unsupported"), so the API sends and receives it as a
// GeoJSON Point and the repository converts it with PostGIS functions (same approach as Zone.geom).
// Note: Area.zone is a plain String? in schema.prisma, not a relation, so the database does not check
// that the zone exists: the service must check it before saving.

// ---------- Reusable field rules ----------

const nameArea = z.string().trim().min(1, "name is required").max(120);
const districtArea = z.string().trim().min(1, "district is required").max(80);
const governorateArea = z.string().trim().min(1, "governorate is required").max(80);

// Same rules as Zone.code, so a code that is valid for a zone is valid here
const zoneCode = zoneCodeSchema.shape.code;

// GeoJSON Point: coordinates are [lng, lat] (GeoJSON puts longitude first)
export const areaCentroid = z
  .object({
    type: z.literal("Point"),
    coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
  })
  .strict();

// ---------- Schemas (validate with .parse) ----------

export const createArea = z
  .object({
    name: nameArea,
    district: districtArea,
    governorate: governorateArea,
    zone: zoneCode.nullable().optional(), // leave out or send null when the area has no zone yet
    centroid: areaCentroid, // required: the column is NOT NULL
  })
  .strict();

// id never changes; everything else can. zone: null removes the area from its zone.
export const updateArea = z
  .object({
    name: nameArea,
    district: districtArea,
    governorate: governorateArea,
    zone: zoneCode.nullable(),
    centroid: areaCentroid,
  })
  .partial()
  .strict()
  .refine(notEmpty, notEmptyMessage);

// Query string: ?limit=20&offset=0&centroid=true
// centroid=true also returns each area's center point (off by default).
export const listArea = paginationSchema.extend({
  centroid: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

// Query string: ?centroid=true  (GET /api/areas/:id)
export const areaCentroidFlag = listArea.pick({ centroid: true });

// Query string: ?lat=33.89&lng=35.50&limit=5  -> the areas closest to this point, nearest first
export const areaNearestSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

// Route params: /api/areas/:id  (params are strings, so coerce)
export const areaId = z.object({
  id: z.coerce.number().int().positive(),
});

// ---------- Types ----------

export type AreaCentroid = z.infer<typeof areaCentroid>;//typescript take the type from schema not write it manually
export type CreateAreaInput = z.infer<typeof createArea>;
export type UpdateAreaInput = z.infer<typeof updateArea>;
export type ListAreasQuery = z.infer<typeof listArea>;
export type AreaNearestQuery = z.infer<typeof areaNearestSchema>;
export type AreaId = z.infer<typeof areaId>;

// What the API returns for an area
export type AreaSummary = {
  id: number;
  name: string;
  district: string;
  governorate: string;
  zone: string | null;
};

// With the center point as GeoJSON
export type AreaWithCentroid = AreaSummary & {
  centroid: AreaCentroid;
};

// One result of the nearest-areas lookup; distance in meters from the given point
export type AreaNearest = AreaWithCentroid & {
  distanceMeters: number;
};
