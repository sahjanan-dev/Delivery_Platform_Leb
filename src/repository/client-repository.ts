import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { UniqueException } from "@/exceptions/unique-exception";
import { AddressRepository } from "@/repository/address-repository";
import { ClientPhoneRepository } from "@/repository/clientPhone-repository";
import { DeliveryProofRepository } from "@/repository/deliveryProof-repository";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type { ClientStatus, ClientSource } from "@/app/generated/prisma/enums";
import type { ClientSummary, ClientWithPhones, CreateClientInput, UpdateClientInput } from "@/types/client-type";
import { ConflictException } from "@/exceptions/conflict-exception";

// clients has no PostGIS column, so the generated Prisma client handles every query.
// waId is unique: a second client with the same WhatsApp id is refused (error P2002).
// areaId is a plain Int column (only indexed, no relation), so the database does NOT check
// that the area exists: the service does that before calling create / update.
// updatedAt has no @updatedAt in the schema, so the repository sets it on every update.

const summarySelect = {
  id: true,
  waId: true,
  name: true,
  profileName: true,
  source: true,
  notes: true,
  title: true,
  gender: true,
  language: true,
  status: true,
  areaId: true,
  preferredTime: true,
  preferredPayment: true,
  marketingConsent: true,
  marketingConsentAt: true,
  nameConfirmedAt: true,
  erasedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ClientSelect;

const withPhonesSelect = {
  ...summarySelect,
  clientPhones: {
    select: { id: true, phone: true, kind: true, isPrimary: true, label: true },
    orderBy: [{ isPrimary: "desc" }, { id: "asc" }], // primary number first
  },
} satisfies Prisma.ClientSelect;

// What the service sends to the database.
// The service fills in marketingConsentAt when marketingConsent changes,
// and nameConfirmedAt when the client confirms their name.
export type ClientCreateData = CreateClientInput & {
  marketingConsentAt?: Date | null;
  nameConfirmedAt?: Date | null;
};
export type ClientUpdateData = UpdateClientInput & {
  marketingConsentAt?: Date | null;
  nameConfirmedAt?: Date | null;
};
export type ClientFilter = {
  status?: ClientStatus;
  source?: ClientSource;
  areaId?: number;
  search?: string;
  includeErased?: boolean;
};

const notFound = (id: number) => new NotFoundException(`No client found with the id ${id}.`);

const waIdTaken = (waId: string) =>
  new UniqueException(`A client with the WhatsApp id "${waId}" already exists.`);

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[ClientRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

// Only the filters that were sent end up in the WHERE.
// search looks in name, profileName and waId, case ignored.
const whereOf = (filter: ClientFilter): Prisma.ClientWhereInput => ({
  ...(filter.status && { status: filter.status }),
  ...(filter.source && { source: filter.source }),
  ...(filter.areaId && { areaId: filter.areaId }),
  ...(!filter.includeErased && { erasedAt: null }),
  ...(filter.search && {
    OR: [
      { name: { contains: filter.search, mode: "insensitive" } },
      { profileName: { contains: filter.search, mode: "insensitive" } },
      { waId: { contains: filter.search } },
    ],
  }),
});

export class ClientRepository {
  // One page of clients, newest first. id is the tie-breaker so pages never overlap.
  static async findMany(filter: ClientFilter, limit: number, offset: number): Promise<ClientSummary[]> {
    try {
      return await prisma.client.findMany({
        where: whereOf(filter),
        select: summarySelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        skip: offset,
      });
    } catch (err) {
      throw databaseError(err, "load the list of clients");
    }
  }

  static async count(filter: ClientFilter): Promise<number> {
    try {
      return await prisma.client.count({ where: whereOf(filter) });
    } catch (err) {
      throw databaseError(err, "count the clients");
    }
  }

  static async findById(id: number): Promise<ClientWithPhones | null> {
    try {
      return await prisma.client.findUnique({ where: { id }, select: withPhonesSelect });
    } catch (err) {
      throw databaseError(err, "load this client");
    }
  }

  // Used when a WhatsApp message arrives: who is writing to us?
  static async findByWaId(waId: string): Promise<ClientWithPhones | null> {
    try {
      return await prisma.client.findUnique({ where: { waId }, select: withPhonesSelect });
    } catch (err) {
      throw databaseError(err, "look up the client by WhatsApp id");
    }
  }

  // Used by the WhatsApp webhook: the client writing to us, created on their first message.
  // Prisma runs this upsert as INSERT ... ON CONFLICT. If two messages from a new client
  // still race and one gets P2002, the client now exists, so it is loaded instead.
  // An existing client is returned unchanged.
  static async findOrCreateByWaId(waId: string, profileName: string | null): Promise<ClientSummary> {
    try {
      return await prisma.client.upsert({
        where: { waId },
        create: { waId, profileName, source: "whatsapp" },
        update: {},
        select: summarySelect,
      });
    } catch (err) {
      if (isPrismaError(err, "P2002")) {
        const existing = await prisma.client.findUnique({ where: { waId }, select: summarySelect });
        if (existing) return existing;
      }
      throw databaseError(err, "find or create the client by WhatsApp id");
    }
  }

  // createdAt, updatedAt and status (active) are filled in by the database when not sent
  // P2002 -> the waId is already used
  static async create(data: ClientCreateData): Promise<ClientSummary> {
    try {
      return await prisma.client.create({ data, select: summarySelect });
    } catch (err) {
      if (isPrismaError(err, "P2002")) throw waIdTaken(data.waId);
      throw databaseError(err, "create the client");
    }
  }

  // Fields that are not sent keep their value; null clears a field.
  // P2025 -> the client does not exist
  static async update(id: number, data: ClientUpdateData): Promise<ClientSummary> {
    try {
      return await prisma.client.update({
        where: { id },
        data: { ...data, updatedAt: new Date() },
        select: summarySelect,
      });
    } catch (err) {
      if (isPrismaError(err, "P2025")) throw notFound(id);
      throw databaseError(err, "update the client");
    }
  }

  // Erases the client's personal data but keeps the row, so past orders still point to a client.
  // waId is unique and required, so it is replaced by "erased-<id>".
  // Phones, saved addresses and the riders' photos are personal data too: their own repositories remove them in the
  // same transaction. The service deletes the photos' files after it.
  static async erase(id: number): Promise<ClientSummary> {
    try {
      return await prisma.$transaction(async (tx) => {
        const now = new Date();
        // P2025 here -> the client does not exist (nothing is deleted, the transaction rolls back)
        const row = await tx.client.update({
          where: { id },
          data: {
            waId: `erased-${id}`,
            name: null,
            profileName: null,
            notes: null,
            title: null,
            gender: null,
            language: null,
            areaId: null,
            preferredTime: null,
            preferredPayment: null,
            marketingConsent: null,
            marketingConsentAt: null,
            nameConfirmedAt: null,
            status: "inactive",
            erasedAt: now,
            updatedAt: now,
          },
          select: summarySelect,
        });
        await ClientPhoneRepository.deleteByClientId(id, tx);
        await AddressRepository.deleteByClientId(id, tx);
        await DeliveryProofRepository.forgetByClientId(id, tx); // photos of their door
        return row;
      });
    } catch (err) {
      if (isPrismaError(err, "P2025")) throw notFound(id);
      throw databaseError(err, "erase the client's personal data");
    }
  }

  // Deleting a client also deletes its phones, addresses, conversations and order forms (onDelete: Cascade).
  // Prefer erase() for clients who have orders.
  static async delete(id: number): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      const orders = await tx.order.count({ where: { clientId: id } });
      if (orders > 0) {
        throw new ConflictException(
          `The client ${id} has ${orders} order(s), so it can't be deleted. Erase their personal data instead.`,
        );
      }
      await tx.client.delete({ where: { id } });
    });
  } catch (err) {
    if (err instanceof ConflictException) throw err;
    if (isPrismaError(err, "P2025")) { throw new NotFoundException(`No client found with the id ${id}.
       It may have already been deleted.`); }   // 404 metel ma kenet
    throw databaseError(err, "delete the client");
  }
}}
