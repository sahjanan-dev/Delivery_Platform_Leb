import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown } from "@/exceptions/prisma-exception";

// delivery_proofs: one row per order that a rider finished. Rows are written by OrderRepository.finish, in the same
// transaction as the order's status, so an order is never finished without its proof.

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[DeliveryProofRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

export class DeliveryProofRepository {
  // The name of the photo's file. null = no proof, or its photo was erased.
  static async findFile(orderId: number): Promise<string | null> {
    try {
      const proof = await prisma.deliveryProof.findUnique({ where: { orderId }, select: { file: true } });
      return proof?.file ?? null;
    } catch (err) {
      throw databaseError(err, "load the photo of this order");
    }
  }

  // Forgets the photos of a client's orders, when their personal data is erased. The files can't be deleted inside a
  // database transaction, so their names wait in proof_files_to_remove.
  static async forgetByClientId(clientId: number, tx: Prisma.TransactionClient): Promise<void> {
    const orders = await tx.order.findMany({ where: { clientId }, select: { id: true } });
    const where = { orderId: { in: orders.map((o) => o.id) }, file: { not: null } };
    const proofs = await tx.deliveryProof.findMany({ where, select: { file: true } });
    await tx.proofFileToRemove.createMany({
      data: proofs.flatMap(({ file }) => (file ? [{ file }] : [])),
      skipDuplicates: true,
    });
    await tx.deliveryProof.updateMany({ where, data: { file: null, fileRemovedAt: new Date() } });
  }

  static async filesToRemove(): Promise<string[]> {
    try {
      return (await prisma.proofFileToRemove.findMany({ select: { file: true } })).map((row) => row.file);
    } catch (err) {
      throw databaseError(err, "load the photos to remove");
    }
  }

  static async markRemoved(file: string): Promise<void> {
    try {
      await prisma.proofFileToRemove.deleteMany({ where: { file } });
    } catch (err) {
      throw databaseError(err, "mark a photo as removed");
    }
  }
}
