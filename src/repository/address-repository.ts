import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type {
  AddressSummary,
  AddressWithPlace,
  CreateAddressInput,
  UpdateAddressInput,
} from "@/types/address-type";

// addresses has no PostGIS column (lat / lng are plain Decimal(9, 6)), so the generated Prisma client
// handles every query. lat / lng come back as Prisma Decimals; they are sent to the client as
// "33.893800" strings (exact, no float rounding), the same way zone prices send priceUsd.
// clientId, zone and areaId are real foreign keys: the database refuses a client, zone or area
// that does not exist (error P2003).

const summarySelect = {
  id: true,
  clientId: true,
  label: true,
  lat: true,
  lng: true,
  zone: true,
  areaId: true,
  building: true,
  floor: true,
  apartment: true,
  landmark: true,
  details: true,
  createdAt: true,
  lastUsedAt: true,
} satisfies Prisma.AddressSelect;

const withPlaceSelect = {
  ...summarySelect,
  area: { select: { id: true, name: true, district: true, governorate: true } },
  zoneRef: { select: { code: true, name: true } },
} satisfies Prisma.AddressSelect;

type SummaryRow = Prisma.AddressGetPayload<{ select: typeof summarySelect }>; // lat / lng: Prisma.Decimal | null
type WithPlaceRow = Prisma.AddressGetPayload<{ select: typeof withPlaceSelect }>; // + area, zoneRef (or null)

// What the service sends to the database
export type AddressCreateData = CreateAddressInput;
export type AddressUpdateData = UpdateAddressInput;
export type AddressFilter = { clientId?: number; zone?: string; areaId?: number };

// Turns a Prisma row into what the API returns: same keys,
// but the Decimal lat / lng become 6-decimal strings (33.8938 -> "33.893800")
const toSummary = (row: SummaryRow): AddressSummary => ({
  ...row,
  lat: row.lat ? row.lat.toFixed(6) : null,
  lng: row.lng ? row.lng.toFixed(6) : null,
});

const toWithPlace = (row: WithPlaceRow): AddressWithPlace => ({
  ...toSummary(row),
  area: row.area,
  zoneRef: row.zoneRef,
});

const notFound = (id: number) => new NotFoundException(`No address found with the id ${id}.`);

// P2003: one of the linked rows is missing. Prisma doesn't say clearly which one, so the message lists them all.
const linkMissing = () =>
  new NotFoundException("The client, zone or area given for this address does not exist.");

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[AddressRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

// Only the filters that were sent end up in the WHERE
const whereOf = (filter: AddressFilter): Prisma.AddressWhereInput => ({
  ...(filter.clientId && { clientId: filter.clientId }),
  ...(filter.zone && { zone: filter.zone }),
  ...(filter.areaId && { areaId: filter.areaId }),
});

export class AddressRepository {
  // One page of addresses, most recently used first.
  // id is the tie-breaker, so two addresses with the same lastUsedAt never swap between pages.
  static async findMany(filter: AddressFilter, limit: number, offset: number): Promise<AddressWithPlace[]> {
    try {
      const rows = await prisma.address.findMany({
        where: whereOf(filter),
        select: withPlaceSelect,
        orderBy: [{ lastUsedAt: "desc" }, { id: "desc" }],
        take: limit,
        skip: offset,
      });
      return rows.map(toWithPlace);
    } catch (err) {
      throw databaseError(err, "load the list of addresses");
    }
  }

  static async count(filter: AddressFilter): Promise<number> {
    try {
      return await prisma.address.count({ where: whereOf(filter) });
    } catch (err) {
      throw databaseError(err, "count the addresses");
    }
  }

  static async findById(id: number): Promise<AddressWithPlace | null> {
    try {
      const row = await prisma.address.findUnique({ where: { id }, select: withPlaceSelect });
      return row ? toWithPlace(row) : null;
    } catch (err) {
      throw databaseError(err, "load this address");
    }
  }

  // createdAt and lastUsedAt are filled in by the database (default now())
  // P2003 -> the client, zone or area does not exist
  static async create(data: AddressCreateData): Promise<AddressSummary> {
    try {
      const row = await prisma.address.create({ data, select: summarySelect });
      return toSummary(row);
    } catch (err) {
      if (isPrismaError(err, "P2003")) throw linkMissing();
      throw databaseError(err, "create the address");
    }
  }

  // Fields that are not sent keep their value; null clears a field.
  // P2025 -> the address does not exist; P2003 -> the new zone or area does not exist
  static async update(id: number, data: AddressUpdateData): Promise<AddressSummary> {
    try {
      const row = await prisma.address.update({ where: { id }, data, select: summarySelect });
      return toSummary(row);
    } catch (err) {
      if (isPrismaError(err, "P2025")) throw notFound(id);
      if (isPrismaError(err, "P2003")) throw linkMissing();
      throw databaseError(err, "update the address");
    }
  }

  // Called when an order uses this address, so it moves to the top of the client's list
  static async touch(id: number): Promise<void> {
    try {
      await prisma.address.update({ where: { id }, data: { lastUsedAt: new Date() } });
    } catch (err) {
      if (isPrismaError(err, "P2025")) throw notFound(id);
      throw databaseError(err, "update when the address was last used");
    }
  }

  // Deletes every saved address of one client (used when the client's personal data is erased).
  // Pass the transaction client (tx) to run it inside another repository's transaction.
  static async deleteByClientId(clientId: number, db: Prisma.TransactionClient = prisma): Promise<number> {
    try {
      const { count } = await db.address.deleteMany({ where: { clientId } });
      return count;
    } catch (err) {
      throw databaseError(err, "delete the client's addresses");
    }
  }

  // orders.pickup_address_id / dropoff_address_id are plain Int columns, not relations,
  // so deleting an address never blocks or changes past orders.
  static async delete(id: number): Promise<void> {
    try {
      await prisma.address.delete({ where: { id } });
    } catch (err) {
      if (isPrismaError(err, "P2025")) {
        throw new NotFoundException(`No address found with the id ${id}. It may have already been deleted.`);
      }
      throw databaseError(err, "delete the address");
    }
  }
}
