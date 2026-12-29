import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { UniqueException } from "@/exceptions/unique-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type { CreateRiderInput, RiderSeen, RiderSummary, RiderWithLoad, UpdateRiderInput } from "@/types/rider-type";

// riders has no PostGIS column, so the generated Prisma client handles every query.
// The Telegram columns are never selected here: they come with the Telegram bot.

const summarySelect = {
  id: true,
  name: true,
  phone: true,
  active: true,
  language: true,
  payPercent: true,
  createdAt: true,
} satisfies Prisma.RiderSelect;

// The orders a rider is busy with right now
const OPEN_STATUSES = ["assigned", "picked_up"] as const;

const withLoadSelect = {
  ...summarySelect,
  _count: { select: { orders: { where: { status: { in: [...OPEN_STATUSES] } } } } },
} satisfies Prisma.RiderSelect;

type WithLoadRow = Prisma.RiderGetPayload<{ select: typeof withLoadSelect }>;

export type RiderFilter = { active?: boolean; search?: string };

const toWithLoad = ({ _count, ...rider }: WithLoadRow): RiderWithLoad => ({ ...rider, openOrders: _count.orders });

const phoneTaken = (phone: string) => new UniqueException(`A rider with the phone number ${phone} already exists.`);

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[RiderRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

// Only the filters that were sent end up in the WHERE.
// The phone is saved as digits only, so the search drops spaces, + and dashes before looking in it.
function whereOf({ active, search }: RiderFilter): Prisma.RiderWhereInput {
  const digits = search?.replace(/\D/g, "");
  return {
    ...(active !== undefined && { active }),
    ...(search && {
      OR: [
        { name: { contains: search, mode: "insensitive" } },
        ...(digits ? [{ phone: { contains: digits } }] : []),
      ],
    }),
  };
}

export class RiderRepository {
  // One page of riders: active ones first, then by name (id last, so pages never overlap)
  static async findMany(filter: RiderFilter, limit: number, offset: number): Promise<RiderWithLoad[]> {
    try {
      const rows = await prisma.rider.findMany({
        where: whereOf(filter),
        select: withLoadSelect,
        orderBy: [{ active: "desc" }, { name: "asc" }, { id: "asc" }],
        take: limit,
        skip: offset,
      });
      return rows.map(toWithLoad);
    } catch (err) {
      throw databaseError(err, "load the list of riders");
    }
  }

  static async count(filter: RiderFilter): Promise<number> {
    try {
      return await prisma.rider.count({ where: whereOf(filter) });
    } catch (err) {
      throw databaseError(err, "count the riders");
    }
  }

  static async findById(id: number): Promise<RiderWithLoad | null> {
    try {
      const row = await prisma.rider.findUnique({ where: { id }, select: withLoadSelect });
      return row ? toWithLoad(row) : null;
    } catch (err) {
      throw databaseError(err, "load this rider");
    }
  }

  // P2002 -> another rider has this phone number
  static async create(data: CreateRiderInput): Promise<RiderSummary> {
    try {
      return await prisma.rider.create({ data, select: summarySelect });
    } catch (err) {
      if (isPrismaError(err, "P2002")) throw phoneTaken(data.phone);
      throw databaseError(err, "create the rider");
    }
  }

  // The old values are in the WHERE of the UPDATE itself, so of two edits at the same moment only one is saved.
  // null -> no rider with this id still has these values (nothing saved)
  // P2002 -> another rider has this phone number
  static async update(id: number, seen: RiderSeen, data: UpdateRiderInput): Promise<RiderSummary | null> {
    try {
      const [rider] = await prisma.rider.updateManyAndReturn({ where: { ...seen, id }, data, select: summarySelect });
      return rider ?? null;
    } catch (err) {
      if (isPrismaError(err, "P2002") && data.phone) throw phoneTaken(data.phone);
      throw databaseError(err, "update the rider");
    }
  }
}
