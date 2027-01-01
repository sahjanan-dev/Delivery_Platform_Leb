import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import type { ActorType, CancelReason, OrderStatus, ParcelSize, ServiceType } from "@/app/generated/prisma/enums";
import { AppException } from "@/exceptions/app-exception";
import { DatabaseException } from "@/exceptions/database-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { isDatabaseDown, isPrismaError } from "@/exceptions/prisma-exception";
import { OrderFormRepository } from "@/repository/orderForm-repository";
import type {
  OrderDetail,
  OrderEventSummary,
  OrderPlace as OrderPlaceView,
  OrderSeen,
  OrderWithNames,
} from "@/types/order-type";
import type { NewProof } from "@/types/proof-type";

// orders has no PostGIS column (lat/lng are plain Float), so the generated Prisma client handles every query.
// Each change is saved in order_events in the same transaction as the change itself.
// riderLinkKey is a secret made here; it is never selected, so it can't leak by mistake.
//
// The status may change between the moment the service reads an order and the moment it writes
// (the client taps Confirm while staff cancel). So every write repeats the expected status in its WHERE,
// and returns false when it no longer matches: nothing was saved.
// A status change by our staff repeats all they saw (status, rider and fee, see OrderSeen): a board left open
// must not undo what a colleague did meanwhile.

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
  retryOfOrderId?: number; // the failed order this one tries again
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
  riderPayUsd?: string | null; // follows priceUsd when the order already has a rider
  codUsd?: string | null;
  codLbp?: bigint | null;
};

// Who moved the order: one of our staff (dashboard), with what they saw, or the rider (their private link).
// assignmentId ties the history line to the link the rider used.
export type OrderStepBy =
  | { actorType: "USER"; actorUserId: string; seen: OrderSeen }
  | { actorType: "RIDER"; actorRiderId: number; assignmentId: number };

// What the service sends to give an order to a rider
export type OrderAssign = {
  riderId: number;
  riderPayPercent: number; // the rider's share of this order, copied so later changes don't touch it
  riderPayUsd: string | null; // "2.40", null when the order has no price yet
  tokenHash: string; // SHA-256 of the rider's link token
};

// The end of a delivery
export type OrderFinish = { noProofReason?: string } & (
  | { status: "delivered"; collectedUsd?: string; collectedLbp?: bigint }
  | { status: "failed"; failReason: string }
);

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
  noProofReason: true,
  cancelReason: true,
  cancelNote: true,
  rating: true,
  createdAt: true,
  stepChangedAt: true,
  assignedAt: true,
  pickedUpAt: true,
  finishedAt: true,
  client: { select: { id: true, name: true, profileName: true, waId: true, language: true } },
  rider: { select: { id: true, name: true, phone: true } },
  pickupArea: { select: { id: true, name: true } },
  dropoffArea: { select: { id: true, name: true } },
} satisfies Prisma.OrderSelect;

const proofSelect = {
  kind: true,
  takenAt: true,
  deviceTime: true,
  lat: true,
  lng: true,
  accuracyM: true,
  distanceM: true,
  file: true,
} satisfies Prisma.DeliveryProofSelect;

const eventSelect = {
  id: true,
  type: true,
  fromStatus: true,
  toStatus: true,
  actorType: true,
  actorUserId: true,
  actorRiderId: true,
  createdAt: true,
  actorUser: { select: { name: true } },
  actorRider: { select: { name: true } },
} satisfies Prisma.OrderEventSelect;

type EventRow = Prisma.OrderEventGetPayload<{ select: typeof eventSelect }>;

// The name of who did it, so staff know whom to ask (a cancel by mistake, for example).
// null for the client and the system, and when that user or rider was deleted.
const toEvent = ({ actorUser, actorRider, ...event }: EventRow): OrderEventSummary => ({
  ...event,
  actorName: actorUser?.name ?? actorRider?.name ?? null,
});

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

// order_events.data is JSON, which has no BigInt: pounds are saved as strings ("900000")
const toJson = (value: object): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v)));

// The order is still as our staff saw it on their screen. Put the fixed status of a step after it.
const asSeen = (seen: OrderSeen): Prisma.OrderWhereInput => ({
  status: seen.status,
  riderId: seen.riderId,
  priceUsd: seen.priceUsd,
});

// Who may still move the order:
//   a rider -> only while their link works: if our staff take the order back at the same moment,
//              the rider's tap changes nothing
//   our staff -> only while the order is as they saw it
const stillTheirs = (by: OrderStepBy): Prisma.OrderWhereInput =>
  by.actorType === "RIDER"
    ? { riderId: by.actorRiderId, OrderAssigments: { some: { id: by.assignmentId, revokedAt: null } } }
    : asSeen(by.seen);

// The history columns of who did a step
const eventActor = (by: OrderStepBy) =>
  by.actorType === "RIDER"
    ? { assignmentId: by.assignmentId, actor: { actorType: by.actorType, actorRiderId: by.actorRiderId } }
    : { assignmentId: undefined, actor: { actorType: by.actorType, actorUserId: by.actorUserId } };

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

  // With its history, oldest first, and the rider's proof
  static async findDetail(id: number): Promise<OrderDetail | null> {
    try {
      const row = await prisma.order.findUnique({
        where: { id },
        select: { ...withNamesSelect, orderevents: { select: eventSelect, orderBy: { id: "asc" } } },
      });
      if (!row) return null;
      const { orderevents, ...order } = row;
      const found = await prisma.deliveryProof.findUnique({ where: { orderId: id }, select: proofSelect });
      let proof: OrderDetail["proof"] = null;
      if (found) {
        const { file, ...rest } = found; // the file's name stays on the server
        proof = { ...rest, hasPhoto: file !== null };
      }
      const retry = await prisma.order.findUnique({ where: { retryOfOrderId: id }, select: { id: true } });
      return { ...toWithNames(order), retriedAsOrderId: retry?.id ?? null, proof, events: orderevents.map(toEvent) };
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

  // A failed order tried again: it starts as "new"
  // null (P2002) -> it was already tried again: retryOfOrderId is unique, so two taps can't make two orders
  static async createRetry(data: OrderCreate & { retryOfOrderId: number }, userId: string): Promise<number | null> {
    try {
      return await prisma.$transaction((tx) =>
        insertOrder(tx, data, "new", { actorType: "USER", actorUserId: userId, data: { source: "retry" } }),
      );
    } catch (err) {
      if (isPrismaError(err, "P2002")) return null;
      if (isPrismaError(err, "P2003")) throw linkMissing();
      throw databaseError(err, "try the order again");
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

  // Sets the fee of a quote.
  // false -> the order is not as our staff saw it any more (not a quote, or another fee)
  static async setQuotePrice(id: number, seen: OrderSeen, priceUsd: string, userId: string): Promise<boolean> {
    if (seen.status !== "quote") return false;
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({ where: { id, ...asSeen(seen) }, data: { priceUsd } });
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

  // Our staff confirm a quote for the client (by phone, for example), at the fee they saw.
  // false -> the order is not as they saw it any more (not a quote, or another fee)
  static async confirmByStaff(id: number, seen: OrderSeen, userId: string): Promise<boolean> {
    if (seen.status !== "quote" || seen.priceUsd === null) return false;
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, ...asSeen(seen) },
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
  // false -> the order is not as our staff saw it any more
  static async cancelByStaff(
    id: number,
    seen: OrderSeen,
    reason: { cancelReason: CancelReason; cancelNote?: string },
    userId: string,
  ): Promise<boolean> {
    const now = new Date();
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, ...asSeen(seen) },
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
            fromStatus: seen.status,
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

  // Gives the order to a rider, in ONE transaction:
  //   1. the order becomes "assigned" with the rider and their pay (pickedUpAt is cleared: when an order that
  //      was picked up goes to another rider, the new one still has to pick it up)
  //   2. the links of the previous riders stop working (assignments revoked, "REASSIGNED")
  //   3. a new link is made for this rider
  //   4. one line of history, tied to the new link
  // Giving it again to the same rider makes a new link: use it when the rider lost the old one.
  // Returns the new assignment's id, or null when the order is not as our staff saw it any more (nothing saved).
  // P2003 -> the rider was deleted in between
  static async assignRider(
    id: number,
    seen: OrderSeen,
    data: OrderAssign,
    userId: string,
  ): Promise<number | null> {
    const now = new Date();
    const { tokenHash, ...rider } = data;
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, ...asSeen(seen) },
          data: { status: "assigned", ...rider, assignedAt: now, pickedUpAt: null, stepChangedAt: now },
        });
        if (count === 0) return null;
        await tx.orderAssignment.updateMany({
          where: { orderId: id, revokedAt: null },
          data: { revokedAt: now, revokedById: userId, revokedReason: "REASSIGNED" },
        });
        const assignment = await tx.orderAssignment.create({
          data: { orderId: id, riderId: data.riderId, tokenHash, assignedAt: now, assignedById: userId },
          select: { id: true },
        });
        await tx.orderEvent.create({
          data: {
            orderId: id,
            assignmentId: assignment.id,
            type: "assigned",
            fromStatus: seen.status,
            toStatus: "assigned",
            actorType: "USER",
            actorUserId: userId,
            data: { riderId: data.riderId },
          },
        });
        return assignment.id;
      });
    } catch (err) {
      if (isPrismaError(err, "P2003")) throw new NotFoundException(`No rider found with the id ${data.riderId}.`);
      throw databaseError(err, "give the order to the rider");
    }
  }

  // Takes the order back from its rider: it is "new" again, waiting for a rider, and the rider's link stops working.
  // false -> the order is not as our staff saw it any more (another rider, another status...)
  static async unassign(id: number, seen: OrderSeen, userId: string): Promise<boolean> {
    if (seen.status !== "assigned" && seen.status !== "picked_up") return false;
    const now = new Date();
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, ...asSeen(seen) },
          data: {
            status: "new",
            riderId: null,
            riderPayPercent: null,
            riderPayUsd: null,
            assignedAt: null,
            pickedUpAt: null,
            stepChangedAt: now,
          },
        });
        if (count === 0) return false;
        await tx.orderAssignment.updateMany({
          where: { orderId: id, revokedAt: null },
          data: { revokedAt: now, revokedById: userId, revokedReason: "UNASSIGNED" },
        });
        await tx.orderEvent.create({
          data: {
            orderId: id,
            type: "unassigned",
            fromStatus: seen.status,
            toStatus: "new",
            actorType: "USER",
            actorUserId: userId,
          },
        });
        return true;
      });
    } catch (err) {
      throw databaseError(err, "take the order back from the rider");
    }
  }

  // The rider has the goods. Done by the rider on their link, or by our staff when the rider calls.
  // false -> the order is not "assigned" any more
  static async markPickedUp(id: number, by: OrderStepBy): Promise<boolean> {
    const now = new Date();
    const { assignmentId, actor } = eventActor(by);
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, ...stillTheirs(by), status: "assigned" },
          data: { status: "picked_up", pickedUpAt: now, stepChangedAt: now },
        });
        if (count === 0) return false;
        await tx.orderEvent.create({
          data: { orderId: id, assignmentId, type: "picked_up", fromStatus: "assigned", toStatus: "picked_up", ...actor },
        });
        return true;
      });
    } catch (err) {
      throw databaseError(err, "mark the order as picked up");
    }
  }

  // Ends the delivery: "delivered" (with the cash collected) or "failed" (with why).
  // The rider's link stops working once the order is finished: the assignment is revoked ("FINISHED").
  // A rider's proof is saved in the same transaction. Our staff have none: data.noProofReason says why.
  // false -> the order is not "picked_up" any more
  static async finish(id: number, data: OrderFinish, by: OrderStepBy, proof?: NewProof): Promise<boolean> {
    const now = new Date();
    const { status, ...fields } = data;
    const { assignmentId, actor } = eventActor(by);
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id, ...stillTheirs(by), status: "picked_up" },
          data: { status, ...fields, stepChangedAt: now, finishedAt: now },
        });
        if (count === 0) return false;
        await tx.orderAssignment.updateMany({
          where: { orderId: id, revokedAt: null },
          data: {
            revokedAt: now,
            revokedById: by.actorType === "USER" ? by.actorUserId : null,
            revokedReason: "FINISHED",
          },
        });
        if (proof && by.actorType === "RIDER") {
          await tx.deliveryProof.create({
            data: { orderId: id, riderId: by.actorRiderId, kind: status, takenAt: now, ...proof },
          });
        }
        await tx.orderEvent.create({
          data: {
            orderId: id,
            assignmentId,
            type: status,
            fromStatus: "picked_up",
            toStatus: status,
            ...actor,
            data: toJson(fields),
          },
        });
        return true;
      });
    } catch (err) {
      throw databaseError(err, `mark the order as ${status}`);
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
