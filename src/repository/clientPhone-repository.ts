import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import type { PhoneKind } from "@/app/generated/prisma/enums";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { UniqueException } from "@/exceptions/unique-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type {
  ClientPhoneSummary,
  CreateClientPhoneInput,
  UpdateClientPhoneInput,
} from "@/types/clientPhone-type";

// client_phones has no PostGIS column, so the generated Prisma client handles every query.
// phone is unique across ALL clients: the same number on a second client is refused (error P2002).
// clientId is a real foreign key: the database refuses a client that does not exist (error P2003).
// isPrimary: the database does NOT stop two primary numbers for one client, so every write that
// makes a number primary first unsets the client's other primary, in the same transaction.

const summarySelect = {
  id: true,
  clientId: true,
  phone: true,
  kind: true,
  isPrimary: true,
  label: true,
  createdAt: true,
} satisfies Prisma.ClientPhoneSelect;

// What the service sends to the database
export type ClientPhoneCreateData = CreateClientPhoneInput;
export type ClientPhoneUpdateData = UpdateClientPhoneInput;
export type ClientPhoneFilter = { clientId?: number; kind?: PhoneKind };

const notFound = (id: number) => new NotFoundException(`No phone number found with the id ${id}.`);

const phoneTaken = (phone: string) =>
  new UniqueException(`The phone number "${phone}" is already saved for a client.`);

const clientMissing = (clientId: number) => new NotFoundException(`No client found with the id ${clientId}.`);

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[ClientPhoneRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

// Only the filters that were sent end up in the WHERE
const whereOf = (filter: ClientPhoneFilter): Prisma.ClientPhoneWhereInput => ({
  ...(filter.clientId && { clientId: filter.clientId }),
  ...(filter.kind && { kind: filter.kind }),
});

// Unsets the client's current primary number (except keepId, the one becoming primary)
const unsetPrimary = (tx: Prisma.TransactionClient, clientId: number, keepId?: number) =>
  tx.clientPhone.updateMany({
    where: { clientId, isPrimary: true, ...(keepId && { id: { not: keepId } }) },
    data: { isPrimary: false },
  });

export class ClientPhoneRepository {
  // One page of phone numbers: primary first, then oldest first.
  // id is the tie-breaker, so pages never overlap.
  static async findMany(filter: ClientPhoneFilter, limit: number, offset: number): Promise<ClientPhoneSummary[]> {
    try {
      return await prisma.clientPhone.findMany({
        where: whereOf(filter),
        select: summarySelect,
        orderBy: [{ isPrimary: "desc" }, { id: "asc" }],
        take: limit,
        skip: offset,
      });
    } catch (err) {
      throw databaseError(err, "load the list of phone numbers");
    }
  }

  static async count(filter: ClientPhoneFilter): Promise<number> {
    try {
      return await prisma.clientPhone.count({ where: whereOf(filter) });
    } catch (err) {
      throw databaseError(err, "count the phone numbers");
    }
  }

  static async findById(id: number): Promise<ClientPhoneSummary | null> {
    try {
      return await prisma.clientPhone.findUnique({ where: { id }, select: summarySelect });
    } catch (err) {
      throw databaseError(err, "load this phone number");
    }
  }

  // Used to find who owns a number (e.g. a call comes in from it)
  static async findByPhone(phone: string): Promise<ClientPhoneSummary | null> {
    try {
      return await prisma.clientPhone.findUnique({ where: { phone }, select: summarySelect });
    } catch (err) {
      throw databaseError(err, "look up the phone number");
    }
  }

  // createdAt and isPrimary (false) are filled in by the database when not sent.
  // isPrimary: true -> the client's old primary number is unset first.
  // P2002 -> the number is already saved; P2003 -> the client does not exist
  static async create(data: ClientPhoneCreateData): Promise<ClientPhoneSummary> {
    try {
      return await prisma.$transaction(async (tx) => {
        if (data.isPrimary) await unsetPrimary(tx, data.clientId);
        return tx.clientPhone.create({ data, select: summarySelect });
      });
    } catch (err) {
      if (isPrismaError(err, "P2002")) throw phoneTaken(data.phone);
      if (isPrismaError(err, "P2003")) throw clientMissing(data.clientId);
      throw databaseError(err, "save the phone number");
    }
  }

  // Fields that are not sent keep their value; null clears the label.
  // isPrimary: true -> the client's other primary number is unset first.
  // P2025 -> the phone number does not exist; P2002 -> the new number is already saved
  static async update(id: number, data: ClientPhoneUpdateData): Promise<ClientPhoneSummary> {
    try {
      return await prisma.$transaction(async (tx) => {
        if (data.isPrimary) {
          const current = await tx.clientPhone.findUnique({ where: { id }, select: { clientId: true } });
          if (!current) throw notFound(id);
          await unsetPrimary(tx, current.clientId, id);
        }
        return tx.clientPhone.update({ where: { id }, data, select: summarySelect });
      });
    } catch (err) {
      if (err instanceof NotFoundException) throw err;
      if (isPrismaError(err, "P2025")) throw notFound(id);
      if (isPrismaError(err, "P2002") && data.phone) throw phoneTaken(data.phone);
      throw databaseError(err, "update the phone number");
    }
  }

  // Makes this number the client's primary one (and unsets the old primary)
  static async setPrimary(id: number): Promise<ClientPhoneSummary> {
    return ClientPhoneRepository.update(id, { isPrimary: true });
  }

  // Deletes every phone number of one client (used when the client's personal data is erased).
  // Pass the transaction client (tx) to run it inside another repository's transaction.
  static async deleteByClientId(clientId: number, db: Prisma.TransactionClient = prisma): Promise<number> {
    try {
      const { count } = await db.clientPhone.deleteMany({ where: { clientId } });
      return count;
    } catch (err) {
      throw databaseError(err, "delete the client's phone numbers");
    }
  }

  // Deleting the primary number leaves the client without one: the service may pick a new primary.
  static async delete(id: number): Promise<void> {
    try {
      await prisma.clientPhone.delete({ where: { id } });
    } catch (err) {
      if (isPrismaError(err, "P2025")) {
        throw new NotFoundException(`No phone number found with the id ${id}. It may have already been deleted.`);
      }
      throw databaseError(err, "delete the phone number");
    }
  }
}
