import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import type { ParcelSize, ServiceType } from "@/app/generated/prisma/enums";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import { OrderFormRepository } from "@/repository/orderForm-repository";

// orders has no PostGIS column (lat/lng are plain Float), so the generated Prisma client handles every query.
// Each status change is saved in order_events in the same transaction as the change itself.
// riderLinkKey is a secret made here; it is never selected, so it can't leak by mistake.

// One side of the order (pickup or dropoff), as the service sends it
export type OrderPlaceData = {
  lat: number;
  lng: number;
  zone: string; // zones.code
  areaId: number | null;
  building?: string;
  floor?: string;
  apartment?: string;
  landmark?: string;
  details?: string;
};

// What the service sends to create a quote from an order form
export type OrderQuoteCreateData = {
  orderFormId: number;
  clientId: number;
  service: ServiceType;
  pickup: OrderPlaceData;
  dropoff: OrderPlaceData;
  size?: ParcelSize;
  items?: string;
  recipientName?: string;
  recipientPhone?: string;
  notes?: string;
  priceUsd: string; // "3.00": kept as a string so Prisma's Decimal gets the exact value
};

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[OrderRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

export class OrderRepository {
  // Turns a submitted order form into an order with the status "quote", in ONE transaction:
  //   1. marks the form as submitted (only if it is not submitted or expired yet)
  //   2. creates the order with its fee
  //   3. adds the first order event (null -> quote, by the customer)
  // Returns the new order's id, or null when the form could not be marked (already submitted or expired):
  // then nothing is saved. Two submits at the same moment -> one gets the id, the other null.
  // P2003 -> the client or a zone/area was deleted in between
  static async createQuoteFromForm(data: OrderQuoteCreateData): Promise<number | null> {
    const { orderFormId, pickup, dropoff, ...order } = data;
    try {
      return await prisma.$transaction(async (tx) => {
        if (!(await OrderFormRepository.markSubmitted(orderFormId, tx))) return null;

        const created = await tx.order.create({
          data: {
            clientId: order.clientId,
            service: order.service,
            status: "quote",
            pickupLat: pickup.lat,
            pickupLng: pickup.lng,
            pickupZone: pickup.zone,
            pickupAreaId: pickup.areaId,
            pickupBuilding: pickup.building ?? null,
            pickupFloor: pickup.floor ?? null,
            pickupApartment: pickup.apartment ?? null,
            pickupLandmark: pickup.landmark ?? null,
            pickupDetails: pickup.details ?? null,
            dropoffLat: dropoff.lat,
            dropoffLng: dropoff.lng,
            dropoffZone: dropoff.zone,
            dropoffAreaId: dropoff.areaId,
            dropoffBuilding: dropoff.building ?? null,
            dropoffFloor: dropoff.floor ?? null,
            dropoffApartment: dropoff.apartment ?? null,
            dropoffLandmark: dropoff.landmark ?? null,
            dropoffDetails: dropoff.details ?? null,
            size: order.size ?? null,
            items: order.items ?? null,
            recipientName: order.recipientName ?? null,
            recipientPhone: order.recipientPhone ?? null,
            notes: order.notes ?? null,
            priceUsd: order.priceUsd,
            riderLinkKey: randomBytes(32).toString("base64url"),
            orderevents: {
              create: {
                type: "created",
                fromStatus: null,
                toStatus: "quote",
                actorType: "CUSTOMER",
                data: { source: "order_form", orderFormId } satisfies Prisma.InputJsonValue,
              },
            },
          },
          select: { id: true },
        });
        return created.id;
      });
    } catch (err) {
      if (err instanceof DatabaseException) throw err; // already explained by markSubmitted
      if (isPrismaError(err, "P2003")) {
        throw new NotFoundException("The client, a zone or an area of this order no longer exists.");
      }
      throw databaseError(err, "save the order");
    }
  }
}
