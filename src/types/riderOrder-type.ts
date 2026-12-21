import { z } from "zod";
import type { Language, OrderStatus, ParcelSize, ServiceType } from "@/app/generated/prisma/enums";
import type { OrderPlace } from "@/types/order-type";

// What a rider sees and does on their private page /r/<token>. The link is an OrderAssignment: it opens one
// order, for one rider, until the order is finished, cancelled or given to someone else.
// The bodies the page sends are in order-type.ts (riderStep). The API is described in docs/api/rider-order.md.

// ---------- Schemas (validate with .parse) ----------

// Route params: /api/rider-orders/:token
// Only checked loosely: a token that matches no link is a 404, whatever it looks like.
export const riderOrderToken = z.object({
  token: z.string().min(1).max(100),
});

// ---------- Types ----------

// The link as saved in the database (used inside the server, never sent to the page)
export type AssignmentLink = {
  id: number;
  orderId: number;
  riderId: number;
  expiresAt: Date | null;
  revokedAt: Date | null;
  revokedReason: string | null;
  rider: { language: Language };
};

// A place with the area's name, and without our own ids
export type RiderPlace = Omit<OrderPlace, "addressId" | "areaId"> & { areaName: string | null };

// What the page gets. The rider's pay, the history and the ids of the client are left out on purpose.
export type RiderOrderView = {
  orderId: number;
  language: Language; // the rider's language
  status: OrderStatus;
  service: ServiceType;
  pickup: RiderPlace;
  dropoff: RiderPlace;
  size: ParcelSize | null;
  items: string | null;
  notes: string | null;
  clientName: string | null;
  clientPhone: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  priceUsd: string | null; // the delivery fee
  codUsd: string | null; // cash to collect for the goods
  codLbp: bigint | null;
};
