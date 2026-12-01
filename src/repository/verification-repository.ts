import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type { SafeVerification } from "@/types/verification-types";

// Fields returned for a verification: never the value (the secret code)
const safeVerificationSelect = {
  id: true,
  identifier: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.VerificationSelect;

// What the service sends to the database
export type VerificationCreateData = {
  id: string;
  identifier: string;
  value: string;
  expiresAt: Date;
};

// identifier never changes
export type VerificationUpdateData = Partial<Pick<VerificationCreateData, "value" | "expiresAt">>;//pick like omit
//to tell the function to choose all the fields in verificationcreatedata without id and identifier

// Only used inside the service to compare codes. Never returned by the API.
export type VerificationSecret = { id: string; value: string };

// Errors that can happen in any query: database down, or something unexpected.
function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[VerificationRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

export class VerificationRepository {
  // One page of verifications, newest first
  static async findMany(limit: number, offset: number): Promise<SafeVerification[]> {
    try {
      return await prisma.verification.findMany({
        select: safeVerificationSelect, // never the value
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], // fixed order so pages never overlap or skip rows
        take: limit,
        skip: offset,
      });
    } catch (err) {
      throw databaseError(err, "load the list of verifications");
    }
  }

  static async count(): Promise<number> {
    try {
      return await prisma.verification.count();
    } catch (err) {
      throw databaseError(err, "count the verifications");
    }
  }

  static async findById(id: string): Promise<SafeVerification | null> {
    try {
      return await prisma.verification.findUnique({ where: { id }, select: safeVerificationSelect });
    } catch (err) {
      throw databaseError(err, "load this verification");
    }
  }

  // All verifications for one identifier (uses the identifier index), newest first
  static async findByIdentifier(identifier: string): Promise<SafeVerification[]> {
    try {
      return await prisma.verification.findMany({
        where: { identifier },
        select: safeVerificationSelect,
        orderBy: { createdAt: "desc" },
      });
    } catch (err) {
      throw databaseError(err, "load the verifications for this identifier");
    }
  }

  // The codes that can still be used for this identifier (not expired), with their value.
  static async findActiveSecrets(identifier: string): Promise<VerificationSecret[]> {
    try {
      return await prisma.verification.findMany({
        where: { identifier, expiresAt: { gt: new Date() } },
        select: { id: true, value: true },
        orderBy: { createdAt: "desc" },
      });
    } catch (err) {
      throw databaseError(err, "check the code");
    }
  }

  static async create(data: VerificationCreateData): Promise<SafeVerification> {
    try {
      return await prisma.verification.create({ data, select: safeVerificationSelect });
    } catch (err) {
      throw databaseError(err, "create the verification");
    }
  }

  static async update(id: string, data: VerificationUpdateData): Promise<SafeVerification> {
    try {
      return await prisma.verification.update({
        where: { id },
        data: { ...data, updatedAt: new Date() },
        select: safeVerificationSelect,
      });
    } catch (err) {
      if (isPrismaError(err, "P2025")) {
        throw new NotFoundException(`No verification found with the id "${id}". It may have been used or deleted.`);
      }
      throw databaseError(err, "update the verification");
    }
  }

  // Use a code once: delete it only if it has not expired yet.
  // Returns false when another request already used it (two requests at the same time).
  static async consume(id: string): Promise<boolean> {// to prevent 2 orders in same time
      try {
      const { count } = await prisma.verification.deleteMany({ where: { id, expiresAt: { gt: new Date() } } });
      return count > 0;
    } catch (err) {
      throw databaseError(err, "use the code");
    }
  }

  static async delete(id: string): Promise<void> {
    try {
      await prisma.verification.delete({ where: { id } });
    } catch (err) {
      if (isPrismaError(err, "P2025")) {
        throw new NotFoundException(`No verification found with the id "${id}". It may have already been deleted.`);
      }
      throw databaseError(err, "delete the verification");
    }
  }

  // Cleanup job: remove every expired row. Returns how many were deleted.
  static async deleteExpired(): Promise<number> {
    try {
      const { count } = await prisma.verification.deleteMany({ where: { expiresAt: { lte: new Date() } } });
      return count;
    } catch (err) {
      throw databaseError(err, "remove expired verifications");
    }
  }
}
