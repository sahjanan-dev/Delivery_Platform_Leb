import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { UniqueException } from "@/exceptions/unique-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type {
  AreaCentroid,
  AreaNearest,
  AreaSummary,
  AreaWithCentroid,
  CreateAreaInput,
  UpdateAreaInput,
} from "@/types/area-type";

// areas.centroid is a PostGIS column that Prisma marks "Unsupported": the generated client can't
// create an area (centroid is required), and can't read or write centroid. So:
//   - reading/updating name, district, governorate, zone -> normal Prisma client
//   - creating an area, or reading/writing centroid       -> raw SQL ($queryRaw / $executeRaw)
// Values are always passed as ${parameters} in raw SQL, never pasted into the SQL text.
//
// GeoJSON in  -> ST_SetSRID(ST_GeomFromGeoJSON(...), 4326)
// GeoJSON out -> ST_AsGeoJSON(centroid)::json

const areaSummarySelect = {
  id: true,
  name: true,
  district: true,
  governorate: true,
  zone: true,
} satisfies Prisma.AreaSelect;

// What the service sends to the database
export type AreaCreateData = CreateAreaInput;
export type AreaUpdateData = UpdateAreaInput;

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[AreaRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

const notFound = (id: number) => new NotFoundException(`No area found with the id ${id}.`);
const nameTaken = (name: string) => new UniqueException(`An area with the name "${name}" already exists.`);

// ST_GeomFromGeoJSON takes text, so the object is sent as a JSON string
const toGeoJson = (centroid: AreaCentroid) => JSON.stringify(centroid);

// Adds the centroid to rows loaded with Prisma: one extra query for the whole page (WHERE id = ANY(...))
async function attachCentroids(rows: AreaSummary[]): Promise<AreaWithCentroid[]> {
  if (rows.length === 0) return [];
  // Keep only the id of each area on this page: [{ id: 1, name: "Hamra", ... }, { id: 7, ... }] -> [1, 7]
  // The query below uses this list to load the centroids of these areas only, all in one query.
  const ids = rows.map((r) => r.id);
  const points = await prisma.$queryRaw<{ id: number; centroid: AreaCentroid }[]>`
    SELECT id, ST_AsGeoJSON(centroid)::json AS centroid
    FROM areas
    WHERE id = ANY(${ids}::int[])`;
  const byId = new Map(points.map((p) => [p.id, p.centroid]));
  return rows.map((r) => ({ ...r, centroid: byId.get(r.id)! }));
}

export class AreaRepository {
  // One page of areas, sorted by name (unique, so pages never overlap or skip rows)
  static async findMany(limit: number, offset: number): Promise<AreaSummary[]> {
    try {
      return await prisma.area.findMany({
        select: areaSummarySelect,
        orderBy: { name: "asc" },
        take: limit,
        skip: offset,
      });
    } catch (err) {
      throw databaseError(err, "load the list of areas");
    }
  }

  // Same page, with each area's center point
  static async findManyWithCentroid(limit: number, offset: number): Promise<AreaWithCentroid[]> {
    try {
      const rows = await prisma.area.findMany({
        select: areaSummarySelect,
        orderBy: { name: "asc" },
        take: limit,
        skip: offset,
      });
      return await attachCentroids(rows);
    } catch (err) {
      throw databaseError(err, "load the list of areas");
    }
  }

  static async count(): Promise<number> {
    try {
      return await prisma.area.count();
    } catch (err) {
      throw databaseError(err, "count the areas");
    }
  }

  static async findById(id: number): Promise<AreaSummary | null> {
    try {
      return await prisma.area.findUnique({ where: { id }, select: areaSummarySelect });
    } catch (err) {
      throw databaseError(err, "load this area");
    }
  }

  static async findByIdWithCentroid(id: number): Promise<AreaWithCentroid | null> {
    try {
      const rows = await prisma.$queryRaw<AreaWithCentroid[]>`
        SELECT id, name, district, governorate, zone, ST_AsGeoJSON(centroid)::json AS centroid
        FROM areas
        WHERE id = ${id}`;
      return rows[0] ?? null; // $queryRaw always returns an array
    } catch (err) {
      throw databaseError(err, "load this area");
    }
  }

  // The areas closest to a point, nearest first.
  // <-> orders by distance on the map (fast with a GiST index on centroid);
  // ST_Distance on ::geography gives the real distance in meters.
  static async findNearest(lat: number, lng: number, limit: number): Promise<AreaNearest[]> {
    try {
      return await prisma.$queryRaw<AreaNearest[]>`
        WITH p AS (SELECT ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326) AS geom)
        SELECT a.id, a.name, a.district, a.governorate, a.zone,
               ST_AsGeoJSON(a.centroid)::json                         AS centroid,
               ST_Distance(a.centroid::geography, p.geom::geography)  AS "distanceMeters"
        FROM areas AS a, p
        ORDER BY a.centroid <-> p.geom, a.id
        LIMIT ${limit}`;
    } catch (err) {
      throw databaseError(err, "find the areas near this location");
    }
  }
   // togeojson (object to string)
   // ST_GeomFromGeoJSON (string to geometry without SRID)
   //ST_SetSRID(..., 4326) (POINT(35.48 33.89) SRID=4326)
   // save in centroid
   //ST_AsGeoJSON(centroid)::json to return { type: "Point", coordinates: [35.48, 33.89] }.not 
   //0101000020E6100000AE4..... in thsi form 

  // Prisma can't create an area (centroid is required and Unsupported), so this is raw SQL.
  // ON CONFLICT (name) DO NOTHING -> no row comes back when the name is already used.
  static async create(data: AreaCreateData): Promise<AreaSummary> {
    let row: AreaSummary | undefined;
    try {
      const rows = await prisma.$queryRaw<AreaSummary[]>`
        INSERT INTO areas (name, district, governorate, zone, centroid)
        VALUES (
          ${data.name},
          ${data.district},
          ${data.governorate},
          ${data.zone ?? null},
          ST_SetSRID(ST_GeomFromGeoJSON(${toGeoJson(data.centroid)}::text), 4326)
        )
        ON CONFLICT (name) DO NOTHING
        RETURNING id, name, district, governorate, zone`;
      row = rows[0];
    } catch (err) {
      throw databaseError(err, "create the area");
    }

    if (!row) throw nameTaken(data.name);
    return row;
  }

  // Change any of the fields. Fields that are not sent keep their value; zone: null clears the zone.
  // Both writes run in one transaction: either all changes are saved or none.
  static async update(id: number, data: AreaUpdateData): Promise<AreaSummary> {
    const { centroid, ...fields } = data;
    try {
      return await prisma.$transaction(async (tx) => {
        if (centroid) {
          const changed = await tx.$executeRaw`
            UPDATE areas
            SET centroid = ST_SetSRID(ST_GeomFromGeoJSON(${toGeoJson(centroid)}::text), 4326)
            WHERE id = ${id}`;
          if (changed === 0) throw notFound(id);
        }

        // P2025 here -> the area does not exist; P2002 -> the new name is already used
        return await tx.area.update({ where: { id }, data: fields, select: areaSummarySelect });
      });
    } catch (err) {
      if (err instanceof NotFoundException) throw err;
      if (isPrismaError(err, "P2025")) throw notFound(id);
      if (isPrismaError(err, "P2002")) throw nameTaken(fields.name ?? "");
      throw databaseError(err, "update the area");
    }
  }

  // Addresses and orders in this area keep existing (their area becomes empty: ON DELETE SET NULL).
  static async delete(id: number): Promise<void> {
    try {
      await prisma.area.delete({ where: { id } });
    } catch (err) {
      if (isPrismaError(err, "P2025")) {
        throw new NotFoundException(`No area found with the id ${id}. It may have already been deleted.`);
      }
      throw databaseError(err, "delete the area");
    }
  }
}
