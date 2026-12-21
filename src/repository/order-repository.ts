import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import type { ActorType, CancelReason, OrderStatus, ParcelSize, ServiceType } from "@/app/generated/prisma/enums";
import { AppException } from "@/exceptions/app-exception";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import { OrderFormRepository } from "@/repository/orderForm-repository";
import type { OrderDetail, OrderPlace as OrderPlaceView, OrderWithNames } from "@/types/order-type";

// orders has no PostGIS column (lat/lng are plain Float), so the generated Prisma client handles every query.
// Each change is saved in order_events in the same transaction as the change itself.
// riderLinkKey is a secret made here; it is never selected, so it can't leak by mistake.
//
// The status may change between the moment the service reads an order and the moment it writes
// (the client taps Confirm while staff cancel). So every write repeats the expected status in its WHERE,
// and returns false when it no longer matches: nothing was saved.

// One side of the order (pickup or dropoff), as the service sends it
export type OrderPlace = {
  addressId?: number | null; // the client's saved address it was copied from
  lat?: number | null;
  lng?: number | null;
  zone?: string | null; // zones.code, null when the point is outside our zones
  areaId?: number | null;
  building?: string | null;
  floor?: string | null;
  apartment?: string | null;
  landmark?: string | null;
  details?: string | null;
};

// What every new order has, wherever it comes from
export type OrderCreate = {
  clientId: number;
  service: ServiceType;
  pickup: OrderPlace;
  dropoff: OrderPlace;
  size?: ParcelSize;
  items?: string;
  recipientName?: string;
  recipientPhone?: string;
  notes?: string;
  priceUsd: string | null; // "3.00": kept as a string so Prisma's Decimal gets the exact value. null = not set yet
  codUsd?: string;
  codLbp?: bigint;
};

// What the service sends to create a quote from an order form
export type OrderQuote = OrderCreate & { orderFormId: number };

export type OrderUpdate = {
  pickup?: OrderPlace;
  dropoff?: OrderPlace;
  size?: ParcelSize | null;
  items?: string | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
  notes?: string | null;
  priceUsd?: string;
  codUsd?: string | null;
  codLbp?: bigint | null;
};

export type OrderFilter = {
  status?: OrderStatus;
  service?: ServiceType;
  needsPrice?: boolean;
  clientId?: number;
  riderId?: number;
  businessId?: number;
  from?: Date;
  to?: Date;
};

const withNamesSelect = {
  id: true,
  clientId: true,
  businessId: true,
  riderId: true,
  retryOfOrderId: true,
  service: true,
  status: true,
  pickupAddressId: true,
  pickupLat: true,
  pickupLng: true,
  pickupZone: true,
  pickupAreaId: true,
  pickupBuilding: true,
  pickupFloor: true,
  pickupApartment: true,
  pickupLandmark: true,
  pickupDetails: true,
  dropoffAddressId: true,
  dropoffLat: true,
  dropoffLng: true,
  dropoffZone: true,
  dropoffAreaId: true,
  dropoffBuilding: true,
  dropoffFloor: true,
  dropoffApartment: true,
  dropoffLandmark: true,
  dropoffDetails: true,
  size: true,
  items: true,
  recipientName: true,
  recipientPhone: true,
  notes: true,
  priceUsd: true,
  codUsd: true,
  codLbp: true,
  collectedUsd: true,
  collectedLbp: true,
  riderPayPercent: true,
  riderPayUsd: true,
  failReason: true,
  cancelReason: true,
  cancelNote: true,
  rating: true,
  createdAt: true,
  stepChangedAt: true,
  assignedAt: true,
  pickedUpAt: true,
  finishedAt: true,
  client: { select: { id: true, name: true, profileName: true, waId: true } },
  rider: { select: { id: true, name: true, phone: true } },
  pickupArea: { select: { id: true, name: true } },
  dropoffArea: { select: { id: true, name: true } },
} satisfies Prisma.OrderSelect;

const eventSelect = {
  id: true,
  type: true,
  fromStatus: true,
  toStatus: true,
  actorType: true,
  actorUserId: true,
  actorRiderId: true,
  createdAt: true,
} satisfies Prisma.OrderEventSelect;

type Row = Prisma.OrderGetPayload<{ select: typeof withNamesSelect }>;

const money = (value: Prisma.Decimal | null) => value?.toFixed(2) ?? null; // "3.00"

// The flat pickup_... / dropoff_... columns become the two places the API returns
function toWithNames(row: Row): OrderWithNames {
  const {
    pickupAddressId, pickupLat, pickupLng, pickupZone, pickupAreaId,
    pickupBuilding, pickupFloor, pickupApartment, pickupLandmark, pickupDetails,
    dropoffAddressId, dropoffLat, dropoffLng, dropoffZone, dropoffAreaId,
    dropoffBuilding, dropoffFloor, dropoffApartment, dropoffLandmark, dropoffDetails,
    ...rest
  } = row;
  const pickup: OrderPlaceView = {
    addressId: pickupAddressId,
    lat: pickupLat,
    lng: pickupLng,
    zone: pickupZone,
    areaId: pickupAreaId,
    building: pickupBuilding,
    floor: pickupFloor,
    apartment: pickupApartment,
    landmark: pickupLandmark,
    details: pickupDetails,
  };
  const dropoff: OrderPlaceView = {
    addressId: dropoffAddressId,
    lat: dropoffLat,
    lng: dropoffLng,
    zone: dropoffZone,
    areaId: dropoffAreaId,
    building: dropoffBuilding,
    floor: dropoffFloor,
    apartment: dropoffApartment,
    landmark: dropoffLandmark,
    details: dropoffDetails,
  };
  return {
    ...rest,
    pickup,
    dropoff,
    priceUsd: money(row.priceUsd),
    codUsd: money(row.codUsd),
    collectedUsd: money(row.collectedUsd),
    riderPayUsd: money(row.riderPayUsd),
  };
}

// The whole place is written: a field that is not sent becomes empty
const pickupColumns = (p: OrderPlace) => ({
  pickupAddressId: p.addressId ?? null,
  pickupLat: p.lat ?? null,
  pickupLng: p.lng ?? null,
  pickupZone: p.zone ?? null,
  pickupAreaId: p.areaId ?? null,
  pickupBuilding: p.building ?? null,
  pickupFloor: p.floor ?? null,
  pickupApartment: p.apartment ?? null,
  pickupLandmark: p.landmark ?? null,
  pickupDetails: p.details ?? null,
});

const dropoffColumns = (p: OrderPlace) => ({
  dropoffAddressId: p.addressId ?? null,
  dropoffLat: p.lat ?? null,
  dropoffLng: p.lng ?? null,
  dropoffZone: p.zone ?? null,
  dropoffAreaId: p.areaId ?? null,
  dropoffBuilding: p.building ?? null,
  dropoffFloor: p.floor ?? null,
  dropoffApartment: p.apartment ?? null,
  dropoffLandmark: p.landmark ?? null,
  dropoffDetails: p.details ?? null,
});

function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[OrderRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

const linkMissing = () => new NotFoundException("The client, a zone or an area of this order does not exist.");

const whereOf = (f: OrderFilter): Prisma.OrderWhereInput => {
  const waiting: Prisma.OrderWhereInput = { status: "quote", priceUsd: null };
  return {
    status: f.status,
    service: f.service,
    clientId: f.clientId,
    riderId: f.riderId,
    businessId: f.businessId,
    createdAt: { gte: f.from, lt: f.to },
    ...(f.needsPrice === true && { AND: waiting }),
    ...(f.needsPrice === false && { NOT: waiting }),
  };
};

// Creates the order and the first line of its history
async function insertOrder(
  tx: Prisma.TransactionClient,
  data: OrderCreate,
  status: Extract<OrderStatus, "quote" | "new">,
  by: { actorType: ActorType; actorUserId?: string; data: Prisma.InputJsonValue },
): Promise<number> {
  const { pickup, dropoff, ...fields } = data;
  const created = await tx.order.create({
    data: {
      ...fields,
      status,
      ...pickupColumns(pickup),
      ...dropoffColumns(dropoff),
      riderLinkKey: randomBytes(32).toString("base64url"),
      orderevents: { create: { type: "created", fromStatus: null, toStatus: status, ...by } },
    },
    select: { id: true },
  });
  return created.id;
}

export class OrderRepository {
  // The newest first; id breaks ties so pages never overlap
  static async findMany(filter: OrderFilter, limit: number, offset: number): Promise<OrderWithNames[]> {
    try {
      const rows = await prisma.order.findMany({
        where: whereOf(filter),
        select: withNamesSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        skip: offset,
      });
      return rows.map(toWithNames);
    } catch (err) {
      throw databaseError(err, "load the list of orders");
    }
  }

  static async count(filter: OrderFilter): Promise<number> {
    try {
      return await prisma.order.count({ where: whereOf(filter) });
    } catch (err) {
      throw databaseError(err, "count the orders");
    }
  }

  static async findById(id: number): Promise<OrderWithNames | null> {
    try {
      const row = await prisma.order.findUnique({ where: { id }, select: withNamesSelect });
      return row ? toWithNames(row) : null;
    } catch (err) {
      throw databaseError(err, "load this order");
    }
  }

  // With its history, oldest first
  static async findDetail(id: number): Promise<OrderDetail | null> {
    try {
      const row = await prisma.order.findUnique({
        where: { id },
        select: { ...withNamesSelect, orderevents: { select: eventSelect, orderBy: { id: "asc" } } },
      });
      if (!row) return null;
      const { orderevents, ...order } = row;
      return { ...toWithNames(order), events: orderevents };
    } catch (err) {
      throw databaseError(err, "load this order");
    }
  }

  // Turns a submitted order form into an order with the status "quote", in ONE transaction:
  //   1. marks the form as submitted (only if it is not submitted or expired yet)
  //   2. creates the order with its fee (null = our staff will set it)
  //   3. adds the first order event (null -> quote, by the customer)
  // Returns the new order's id, or null when the form could not be marked (already submitted or expired):
  // then nothing is saved. Two submits at the same moment -> one gets the id, the other null.
  // P2003 -> the client or a zone/area was deleted in between
  static async createQuote({ orderFormId, ...data }: OrderQuote): Promise<number | null> {
    try {
      return await prisma.$transaction(async (tx) => {
        if (!(await OrderFormRepository.markSubmitted(orderFormId, tx))) return null;
        return insertOrder(tx, data, "quote", {
          actorType: "CUSTOMER",
          data: { source: "order_form", orderFormId },
        });
      });
    } catch (err) {
      if (err instanceof AppException) throw err; // already explained by markSubmitted
      if (isPrismaError(err, "P2003")) throw linkMissing();
      throw databaseError(err, "save the order");
    }
  }

  // An order typed in by our staff: it starts as "new"
  static async createByStaff(data: OrderCreate, userId: string): Promise<number> {
    try {
      return await prisma.$transaction((tx) =>
        insertOrder(tx, data, "new", { actorType: "USER", actorUserId: userId, data: { source: "staff" } }),
      );
    } catch (err) {
      if (isPrismaError(err, "P2003")) throw linkMissing();
      throw databaseError(err, "save the order");
    }
  }

  // Changes the details of an order. The history keeps the names of the changed fields.
  // false -> the order is no longer in the status the service saw
  static async update(id: number, status: OrderStatus, data: OrderUpdate, userId: string): Promise<boolean> {
    const { pickup, dropoff, ...fields } = data;
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, status },
          data: { ...fields, ...(pickup && pickupColumns(pickup)), ...(dropoff && dropoffColumns(dropoff)) },
        });
        if (count === 0) return false;
        await tx.orderEvent.create({
          data: {
            orderId: id,
            type: "updated",
            fromStatus: status,
            toStatus: status,
            actorType: "USER",
            actorUserId: userId,
            data: { fields: Object.keys(data) },
          },
        });
        return true;
      });
    } catch (err) {
      if (isPrismaError(err, "P2003")) throw linkMissing();
      throw databaseError(err, "update the order");
    }
  }

  // Sets the fee of a quote. false -> the order is not a quote any more
  static async setQuotePrice(id: number, priceUsd: string, userId: string): Promise<boolean> {
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({ where: { id, status: "quote" }, data: { priceUsd } });
        if (count === 0) return false;
        await tx.orderEvent.create({
          data: {
            orderId: id,
            type: "priced",
            fromStatus: "quote",
            toStatus: "quote",
            actorType: "USER",
            actorUserId: userId,
            data: { priceUsd },
          },
        });
        return true;
      });
    } catch (err) {
      throw databaseError(err, "set the price of the order");
    }
  }

  // Our staff confirm a quote for the client (by phone, for example).
  // false -> the order is not a quote any more, or it has no price
  static async confirmByStaff(id: number, userId: string): Promise<boolean> {
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, status: "quote", priceUsd: { not: null } },
          data: { status: "new", stepChangedAt: new Date() },
        });
        if (count === 0) return false;
        await tx.orderEvent.create({
          data: {
            orderId: id,
            type: "confirmed",
            fromStatus: "quote",
            toStatus: "new",
            actorType: "USER",
            actorUserId: userId,
          },
        });
        return true;
      });
    } catch (err) {
      throw databaseError(err, "confirm the order");
    }
  }

  // Cancels an order. If a rider has it, their link stops working (the assignment is revoked).
  // false -> the order is no longer in the status the service saw
  static async cancelByStaff(
    id: number,
    fromStatus: OrderStatus,
    reason: { cancelReason: CancelReason; cancelNote?: string },
    userId: string,
  ): Promise<boolean> {
    const now = new Date();
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, status: fromStatus },
          data: { status: "cancelled", ...reason, stepChangedAt: now, finishedAt: now },
        });
        if (count === 0) return false;
        await tx.orderAssignment.updateMany({
          where: { orderId: id, revokedAt: null },
          data: { revokedAt: now, revokedById: userId, revokedReason: "CANCELLED" },
        });
        await tx.orderEvent.create({
          data: {
            orderId: id,
            type: "cancelled",
            fromStatus,
            toStatus: "cancelled",
            actorType: "USER",
            actorUserId: userId,
            data: reason,
          },
        });
        return true;
      });
    } catch (err) {
      throw databaseError(err, "cancel the order");
    }
  }

  // The client answered a quote: "new" (confirmed) or "cancelled" (declined).
  // The status is changed only if the order is theirs and still a quote, and a confirmation counts only for
  // the price the client saw: seenPriceUsd comes from the button they tapped.
  // The check and the update are one query, so two taps at the same moment change it once.
  // Returns the status the order has now, whether or not this call changed it (a second tap or a Meta
  // retry finds it already changed), or null when this client has no such order.
  // "quote" -> not changed, because our staff changed the price after that message.
  static async answerQuote(
    id: number,
    clientId: number,
    answer: { status: "new"; seenPriceUsd: string } | { status: "cancelled" },
  ): Promise<OrderStatus | null> {
    const now = new Date();
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: {
            id,
            clientId,
            status: "quote",
            ...(answer.status === "new" && { priceUsd: answer.seenPriceUsd }),
          },
          data: {
            status: answer.status,
            stepChangedAt: now,
            ...(answer.status === "cancelled" && { cancelReason: "client_declined", finishedAt: now }),
          },
        });
        if (count === 0) {
          const order = await tx.order.findFirst({ where: { id, clientId }, select: { status: true } });
          return order?.status ?? null;
        }
        await tx.orderEvent.create({
          data: {
            orderId: id,
            type: answer.status === "new" ? "confirmed" : "cancelled",
            fromStatus: "quote",
            toStatus: answer.status,
            actorType: "CUSTOMER",
            data: { source: "whatsapp" },
          },
        });
        return answer.status;
      });
    } catch (err) {
      throw databaseError(err, "save the client's answer to the quote");
    }
  }
}
