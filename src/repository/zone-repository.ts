import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { BadRequestException } from "@/exceptions/bad-request-exception";
import { ConflictException } from "@/exceptions/conflict-exception";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { UniqueException } from "@/exceptions/unique-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type { ZoneGeometry, ZoneSummary, ZoneWithGeometry } from "@/types/zone-types";

// zones.geom is a PostGIS column that Prisma marks "Unsupported": the generated client
// can't create a zone, and can't read or write geom. So every query that touches geom
// is raw SQL. Values are always passed as ${parameters} in $queryRaw, never pasted into the SQL text.
//
// GeoJSON in  -> ST_Multi(ST_SetSRID)(Spatial Reference System Identifier،)(ST_GeomFromGeoJSON(...), 4326))  (a Polygon becomes a 1-part MultiPolygon)
// GeoJSON out -> ST_AsGeoJSON(geom)::json

const zoneSummarySelect = { code: true, name: true } satisfies Prisma.ZoneSelect;

// What the service sends to the database
export type ZoneCreateData = { code: string; name: string; geometry: ZoneGeometry };
export type ZoneUpdateData = Partial<Pick<ZoneCreateData, "name" | "geometry">>;

// One row back from the create/update statements below
type WriteResult = { valid: boolean; reason: string | null; code: string | null; name: string | null };

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[ZoneRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

// A shape that crosses itself, has overlapping parts, etc. PostGIS explains why in `reason`.
function invalidShape(reason: string | null): BadRequestException {
  return new BadRequestException(
    `The zone shape is not valid${reason ? `: ${reason}` : ""}. Please redraw it.`,
    "INVALID_GEOMETRY",
  );
}

const toGeoJson = (geometry: ZoneGeometry | undefined) => (geometry ? JSON.stringify(geometry) : null);//ife geometry=zonegeometry transform the geometry from json to string else return null
// because ST_GeomFromGeoJSON in postgis accept a string

export class ZoneRepository {
  // One page of zones, sorted by code
  static async findMany(limit: number, offset: number): Promise<ZoneSummary[]> {
    try {
      return await prisma.zone.findMany({
        select: zoneSummarySelect,
        orderBy: { code: "asc" }, // code is unique, so pages never overlap or skip rows// from A to Z
        take: limit,
        skip: offset,
      });
    } catch (err) {
      throw databaseError(err, "load the list of zones");
    }
  }

  // Same page, with each zone's shape
  static async findManyWithGeometry(limit: number, offset: number): Promise<ZoneWithGeometry[]> {
    try {
      return await prisma.$queryRaw<ZoneWithGeometry[]>`
        SELECT code, name, ST_AsGeoJSON(geom)::json AS geometry
        FROM zones
        ORDER BY code ASC
        LIMIT ${limit} OFFSET ${offset}`;
    } catch (err) {
      throw databaseError(err, "load the list of zones");
    }
  }

  static async count(): Promise<number> {
    try {
      return await prisma.zone.count();
    } catch (err) {
      throw databaseError(err, "count the zones");
    }
  }

  static async findByCode(code: string): Promise<ZoneSummary | null> {
    try {
      return await prisma.zone.findUnique({ where: { code }, select: zoneSummarySelect });
    } catch (err) {
      throw databaseError(err, "load this zone");
    }
  }
  //  queryraw write my own sql and send it to the database
  // geom is PostGIS binary that Prisma can't read, so ST_AsGeoJSON converts it to GeoJSON text,
  // ::json makes the driver return it as an object, and AS geometry names the field for ZoneWithGeometry.
  //return rows[0] ?? null; ==>>// first row, or null if no zone was found ($queryRaw always returns an array)
  static async findByCodeWithGeometry(code: string): Promise<ZoneWithGeometry | null> {
    try {
      const rows = await prisma.$queryRaw<ZoneWithGeometry[]>`//  queryraw write my own sql and send it to the database
        SELECT code, name, ST_AsGeoJSON(geom)::json AS geometry 
        FROM zones
        WHERE code = ${code}`;
      return rows[0] ?? null;
    } catch (err) {
      throw databaseError(err, "load this zone");
    }
  }

  // The zone that contains this point (uses the GiST index on geom).
  // ST_Covers also counts a point lying exactly on the border.
  // If zones overlap, the smallest one wins (the most precise match).
  static async findContaining(lat: number, lng: number): Promise<ZoneSummary | null> {
    try {
      const rows = await prisma.$queryRaw<ZoneSummary[]>`
        SELECT code, name
        FROM zones
        WHERE ST_Covers(geom, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326))
        ORDER BY ST_Area(geom) ASC, code ASC
        LIMIT 1`;
      return rows[0] ?? null;
    } catch (err) {
      throw databaseError(err, "find the zone for this location");
    }
  }

  // One statement: build the shape, check it is valid, insert unless the code is taken.
  // Always returns one row, so we can tell "invalid shape" from "code already used".
  //geom MULTIPOLYGON(((35.4 33.8, 35.6 33.8, 35.6 34, 35.4 34, 35.4 33.8)))   -- SRID 4326(select ST_Multi.... line 130)
  static async create(data: ZoneCreateData): Promise<ZoneSummary> {
    let row: WriteResult | undefined;
    try {
      const rows = await prisma.$queryRaw<WriteResult[]>`
        WITH g AS (
          SELECT ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(${toGeoJson(data.geometry)}::text), 4326)) AS geom
        ),
        ins AS (
          INSERT INTO zones (code, name, geom)
          SELECT ${data.code}, ${data.name}, g.geom FROM g
          WHERE ST_IsValid(g.geom)
          ON CONFLICT (code) DO NOTHING
          RETURNING code, name
        )
        SELECT
          (SELECT ST_IsValid(geom) FROM g)       AS valid,
          (SELECT ST_IsValidReason(geom) FROM g) AS reason,
          ins.code,
          ins.name
        FROM (SELECT 1) AS one
        LEFT JOIN ins ON true`;
      row = rows[0];
    } catch (err) {
      throw databaseError(err, "create the zone");
    }

    if (!row?.valid) throw invalidShape(row?.reason ?? null);// Shape is invalid (or no row came back) -> 400 INVALID_GEOMETRY, 
    //with PostGIS's reason if it gave one
    if (!row.code || !row.name) throw new UniqueException(`A zone with the code "${data.code}" already exists.`);
    return { code: row.code, name: row.name };
  }

  // Change the name and/or the shape. Fields that are not sent keep their value.
  static async update(code: string, data: ZoneUpdateData): Promise<ZoneSummary> {
    let row: WriteResult | undefined;
    try {
      const rows = await prisma.$queryRaw<WriteResult[]>`
        WITH g AS (
          SELECT ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(${toGeoJson(data.geometry)}::text), 4326)) AS geom
        ),
        upd AS (
          UPDATE zones AS z
          SET name = COALESCE(${data.name ?? null}::text, z.name),
              geom = COALESCE(g.geom, z.geom)
          FROM g
          WHERE z.code = ${code}
            AND (g.geom IS NULL OR ST_IsValid(g.geom))
          RETURNING z.code, z.name
        )
        SELECT
          (SELECT geom IS NULL OR ST_IsValid(geom) FROM g) AS valid,
          (SELECT ST_IsValidReason(geom) FROM g)           AS reason,
          upd.code,
          upd.name
        FROM (SELECT 1) AS one
        LEFT JOIN upd ON true`;
      row = rows[0];
    } catch (err) {
      throw databaseError(err, "update the zone");
    }

    if (!row?.valid) throw invalidShape(row?.reason ?? null);
    if (!row.code || !row.name) throw new NotFoundException(`No zone found with the code "${code}".`);
    return { code: row.code, name: row.name };
  }

  // Addresses and orders in this zone keep existing (their zone becomes empty: ON DELETE SET NULL).
  // Prices from/to this zone block the delete (ON DELETE RESTRICT): remove them first.
  static async delete(code: string): Promise<void> {
    try {
      await prisma.zone.delete({ where: { code } });
    } catch (err) {
      if (isPrismaError(err, "P2025")) {
        throw new NotFoundException(`No zone found with the code "${code}". It may have already been deleted.`);
      }
      if (isPrismaError(err, "P2003")) {
        throw new ConflictException(
          `The zone "${code}" still has delivery prices. Remove the prices from and to this zone first.`,
        );
      }
      throw databaseError(err, "delete the zone");
    }
  }
}
