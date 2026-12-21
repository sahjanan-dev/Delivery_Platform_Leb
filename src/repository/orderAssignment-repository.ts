import { prisma } from "@/lib/prisma";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown } from "@/exceptions/prisma-exception";
import type { AssignmentLink } from "@/types/riderOrder-type";

// order_assignments: one row for each time an order is given to a rider, with the hash of their link's token.
// Rows are written by OrderRepository, in the same transaction as the order's status. Here we only read.

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[OrderAssignmentRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

export class OrderAssignmentRepository {
  // The assignment behind a rider's link. null = no link has this token.
  // Stopped links are returned too: the service decides what to tell the rider.
  static async findByTokenHash(tokenHash: string): Promise<AssignmentLink | null> {
    try {
      return await prisma.orderAssignment.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          orderId: true,
          riderId: true,
          expiresAt: true,
          revokedAt: true,
          revokedReason: true,
          rider: { select: { language: true } },
        },
      });
    } catch (err) {
      throw databaseError(err, "load the rider's link");
    }
  }
}
