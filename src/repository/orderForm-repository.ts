import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import type { Language, ServiceType } from "@/app/generated/prisma/enums";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import type { OrderFormSummary, OrderFormWithClient } from "@/types/orderForm-type";

// order_forms has no PostGIS column, so the generated Prisma client handles every query.
// clientId is a real foreign key: the database refuses a client that does not exist (error P2003).
// Only the SHA-256 hash of the link's token is saved. It is never selected, so it can't leak by mistake.

const summarySelect = {
  id: true,
  clientId: true,
  service: true,
  language: true,
  createdAt: true,
  expiresAt: true,
  submittedAt: true,
} satisfies Prisma.OrderFormSelect;

const withClientSelect = {
  ...summarySelect,
  client: { select: { waId: true, name: true, profileName: true, status: true } },
} satisfies Prisma.OrderFormSelect;

// What the service sends to the database
export type OrderFormCreateData = {
  clientId: number;
  service: ServiceType;
  language: Language;
  tokenHash: string;
  expiresAt: Date;
};

const clientMissing = (clientId: number) => new NotFoundException(`No client found with the id ${clientId}.`);

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[OrderFormRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

export class OrderFormRepository {
  // Called when the bot sends a new link. createdAt is filled in by the database.
  // P2003 -> the client does not exist
  static async create(data: OrderFormCreateData): Promise<OrderFormSummary> {
    try {
      return await prisma.orderForm.create({ data, select: summarySelect });
    } catch (err) {
      if (isPrismaError(err, "P2003")) throw clientMissing(data.clientId);
      throw databaseError(err, "create the order form");
    }
  }

  // The form behind a link, with the client it was sent to. null = no form has this token.
  // Expired and already submitted forms are returned too: the service decides what to tell the client.
  static async findByTokenHash(tokenHash: string): Promise<OrderFormWithClient | null> {
    try {
      return await prisma.orderForm.findUnique({ where: { tokenHash }, select: withClientSelect });
    } catch (err) {
      throw databaseError(err, "load the order form");
    }
  }

  // Marks the form as submitted. Returns false when it was already submitted or has expired.
  // Check and update are one single query, so if the client submits twice at the same moment
  // only one call gets true.
  // Call it inside the transaction that creates the order (tx), so both are saved or neither is.
  static async markSubmitted(id: number, tx: Prisma.TransactionClient): Promise<boolean> {
    const now = new Date();
    try {
      const { count } = await tx.orderForm.updateMany({
        where: { id, submittedAt: null, expiresAt: { gt: now } },
        data: { submittedAt: now },
      });
      return count === 1;
    } catch (err) {
      throw databaseError(err, "submit the order form");
    }
  }
}
