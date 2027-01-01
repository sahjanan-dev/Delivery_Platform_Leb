import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { UniqueException } from "@/exceptions/unique-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type { ZonePriceKey, ZonePriceSummary, ZonePriceWithZones } from "@/types/zonePrice-type";

// zone_prices has no PostGIS column, so the generated Prisma client handles every query.
// priceUsd comes back as a Prisma Decimal; it is sent to the client as a "3.50" string (exact, no float rounding).

const zoneNameSelect = { code: true, name: true } satisfies Prisma.ZoneSelect;

const withZonesSelect = {
  fromZone: true,
  toZone: true,
  priceUsd: true,
  from: { select: zoneNameSelect },
  to: { select: zoneNameSelect },
} satisfies Prisma.ZonePriceSelect;

const summarySelect = { fromZone: true, toZone: true, priceUsd: true } satisfies Prisma.ZonePriceSelect;

type SummaryRow = Prisma.ZonePriceGetPayload<{ select: typeof summarySelect }>;// = { fromZone: string; toZone: string; priceUsd: Prisma.Decimal }
type WithZonesRow = Prisma.ZonePriceGetPayload<{ select: typeof withZonesSelect }>;// = {
//     fromZone: string; toZone: string; priceUsd: Prisma.Decimal;
//     from: { code: string; name: string };
//     to:   { code: string; name: string };
//   }

// What the service sends to the database
export type ZonePriceCreateData = ZonePriceKey & { priceUsd: string };
export type ZonePriceFilter = Partial<ZonePriceKey>;

//Turns a Prisma row into what the API returns: same keys,
//  but the Decimal price becomes a 2-decimal string (3.5 -> "3.50")
const toSummary = (row: SummaryRow): ZonePriceSummary => ({
  fromZone: row.fromZone,//entier row from fromZone
  toZone: row.toZone,//entier row from toZone
  priceUsd: row.priceUsd.toFixed(2),//convert decimal to string
});

const toWithZones = (row: WithZonesRow): ZonePriceWithZones => ({ ...toSummary(row), from: row.from, to: row.to });

// The composite primary key, as Prisma wants it in `where`
const byKey = ({ fromZone, toZone }: ZonePriceKey) => ({ fromZone_toZone: { fromZone, toZone } });

const notFound = ({ fromZone, toZone }: ZonePriceKey) =>
  new NotFoundException(`No price found from zone "${fromZone}" to zone "${toZone}".`);

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[ZonePriceRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

// Only the filters that were sent end up in the WHERE
const whereOf = (filter: ZonePriceFilter): Prisma.ZonePriceWhereInput => ({
  ...(filter.fromZone && { fromZone: filter.fromZone }),
  ...(filter.toZone && { toZone: filter.toZone }),
});

export class ZonePriceRepository {
  // One page of prices, sorted by fromZone then toZone (the key, so pages never overlap or skip rows)
  static async findMany(filter: ZonePriceFilter, limit: number, offset: number): Promise<ZonePriceWithZones[]> {
    try {
      const rows = await prisma.zonePrice.findMany({
        where: whereOf(filter),
        select: withZonesSelect,
        orderBy: [{ fromZone: "asc" }, { toZone: "asc" }],
        take: limit,
        skip: offset,
      });
      return rows.map(toWithZones);
    } catch (err) {
      throw databaseError(err, "load the list of prices");
    }
  }

  static async count(filter: ZonePriceFilter): Promise<number> {
    try {
      return await prisma.zonePrice.count({ where: whereOf(filter) });
    } catch (err) {
      throw databaseError(err, "count the prices");
    }
  }

  static async findByKey(key: ZonePriceKey): Promise<ZonePriceWithZones | null> {
    try {
      const row = await prisma.zonePrice.findUnique({ where: byKey(key), select: withZonesSelect });
      return row ? toWithZones(row) : null;
    } catch (err) {
      throw databaseError(err, "load this price");
    }
  }

  // P2002 -> this pair already has a price (use PATCH to change it)
  // P2003 -> one of the zones was deleted between the service's check and this insert
  static async create(data: ZonePriceCreateData): Promise<ZonePriceSummary> {
    try {
      const row = await prisma.zonePrice.create({ data, select: summarySelect });
      return toSummary(row);
    } catch (err) {
      if (isPrismaError(err, "P2002")) {
        throw new UniqueException(
          `A price from zone "${data.fromZone}" to zone "${data.toZone}" already exists. Update it instead.`,
        );
      }
      if (isPrismaError(err, "P2003")) {
        throw new NotFoundException(`Zone "${data.fromZone}" or zone "${data.toZone}" does not exist.`);
      }
      throw databaseError(err, "create the price");
    }
  }

  // Saves only if the price is still seenPriceUsd, in one statement, so two admins can't both win.
  // null -> the price is another one now, or there is none
  static async update(key: ZonePriceKey, seenPriceUsd: string, priceUsd: string): Promise<ZonePriceSummary | null> {
    try {
      const [row] = await prisma.zonePrice.updateManyAndReturn({
        where: { fromZone: key.fromZone, toZone: key.toZone, priceUsd: seenPriceUsd },
        data: { priceUsd },
        select: summarySelect,
      });
      return row ? toSummary(row) : null;
    } catch (err) {
      throw databaseError(err, "update the price");
    }
  }

  // Orders keep their own copy of the price (orders.price_usd), so deleting a price never changes past orders.
  static async delete(key: ZonePriceKey): Promise<void> {
    try {
      await prisma.zonePrice.delete({ where: byKey(key) });
    } catch (err) {
      if (isPrismaError(err, "P2025")) throw notFound(key);
      throw databaseError(err, "delete the price");
    }
  }
}
