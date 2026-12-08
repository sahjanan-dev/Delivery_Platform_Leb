import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown } from "@/exceptions/prisma-exception";

// Owns the client_phones table. Only what other modules need so far;
// the full phone module (list / create / update / set primary) comes with its own types and service.

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[ClientPhoneRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

export class ClientPhoneRepository {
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
}
