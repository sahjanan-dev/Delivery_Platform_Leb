import { z } from "zod";
import {
  CancelReason,
  OrderStatus,
  ParcelSize,
  ServiceType,
  type ActorType,
  type Language,
} from "@/app/generated/prisma/enums";
import { bigintSchema, bodyId, notEmpty, notEmptyMessage, paginationSchema, phoneSchema, urlId } from "@/types/common";
import { proofLocation, type ProofSummary } from "@/types/proof-type";
import { zoneCodeSchema } from "@/types/zone-types";

// An Order is one delivery, from a pickup place to a dropoff place:
//   service      -> "package" (send something) or "errand" (buy & bring; the pickup is the shop)
//   status       -> where the order is now, see NEXT_STATUSES below
//   clientId     -> the client who ordered (clients.id), or null for a business order
//   businessId   -> the business who ordered. Business orders come with the business module:
//                   for now staff can only create orders for a client
//   priceUsd     -> the delivery fee, Decimal(8, 2)
//   codUsd / codLbp             -> cash the rider must collect for the goods (cash on delivery)
//   collectedUsd / collectedLbp -> cash the rider really collected
//   riderPayPercent / riderPayUsd -> the rider's share
//   riderLinkKey -> a secret made by the server. It is never returned by the API
//   stepChangedAt -> when the status last changed
// Each status change is also saved in order_events, with who did it.

// ---------- Status ----------

// Which status may come after which:
//   quote     -> the client has not confirmed yet. priceUsd null = our staff must set the fee first
//   new       -> confirmed, waiting for a rider
//   assigned  -> a rider has it. It can go to another rider (assigned again) or back to new (rider removed)
//   picked_up -> the rider has the goods. Staff can still give it to another rider, take it back or cancel it
//   delivered, failed, cancelled -> finished, nothing comes after. Retrying a failed order makes a new one
export const NEXT_STATUSES: Record<OrderStatus, readonly OrderStatus[]> = {
  quote: ["new", "cancelled"],
  new: ["assigned", "cancelled"],
  assigned: ["assigned", "new", "picked_up", "cancelled"],
  picked_up: ["assigned", "new", "delivered", "failed", "cancelled"],
  delivered: [],
  failed: [],
  cancelled: [],
};

// The details of an order can be changed only until the rider picks it up
export const EDITABLE_STATUSES: readonly OrderStatus[] = ["quote", "new", "assigned"];

// ---------- Reusable field rules ----------

const textOrder = z.string().trim().min(1).max(100); // building, floor, apartment, landmark, recipientName
const longTextOrder = z.string().trim().min(1).max(500); // details, items, notes, failReason, cancelNote

// Same rules as Zone.code, so a code that is valid for a zone is valid here
const zoneCode = zoneCodeSchema.shape.code;

// Dollars: accept 3, 3.5 or "3.50". Kept as a string so no float rounding happens before it reaches Prisma's Decimal.
const usd = (name: string, max: number) =>
  z
    .union([z.number(), z.string().trim()])
    .transform((v) => String(v))
    .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), {
      message: `${name} must be a non-negative amount with at most 2 decimals`,
    })
    .refine((v) => Number(v) <= max, { message: `${name} must be at most ${max}` });

const priceUsd = usd("priceUsd", 999999.99); // Decimal(8, 2)
const codUsd = usd("codUsd", 99999999.99); // Decimal(10, 2)
const collectedUsd = usd("collectedUsd", 99999999.99); // Decimal(10, 2)

// Lebanese pounds: a whole number, saved as a BigInt
const MAX_LBP = BigInt("1000000000000"); // far above any real order, to catch typing mistakes
const lbp = (name: string) =>
  //// bigintSchema first turns the input (900000 or "900000") into a BigInt, called v here.
// .refine() then adds our own rule: true -> v is accepted, false -> refused with the message below.
//   v >= BigInt(0) -> not negative (0 is allowed)
//   v <= MAX_LBP   -> not above the maximum
// && means both must be true. 
// BigInt(0) is the number 0 written as a BigInt, the same type as v.
  bigintSchema.refine((v) => v >= BigInt(0) && v <= MAX_LBP, {
    message: `${name} must be between 0 and ${MAX_LBP}`,
  });

// Where to pick up or drop off. To know the place we need at least one of:
//   addressId -> one of the client's saved addresses (the service copies it into the order)
//   lat + lng -> a point on the map (the service finds the zone from it when zone is not sent)
//   zone      -> a zone code
const orderPlace = z
  .object({
    addressId: bodyId.optional(),
    lat: z.number().min(-90).max(90).optional(), // plain numbers: orders stores them as Float
    lng: z.number().min(-180).max(180).optional(),
    zone: zoneCode.optional(),
    areaId: bodyId.optional(),
    building: textOrder.optional(),
    floor: textOrder.optional(),
    apartment: textOrder.optional(),
    landmark: textOrder.optional(),
    details: longTextOrder.optional(),
  })
  .strict()
  .refine((p) => (p.lat === undefined) === (p.lng === undefined), {
    message: "lat and lng must be sent together",
    path: ["lat"],
  })
  .refine((p) => p.addressId !== undefined || p.lat !== undefined || p.zone !== undefined, {
    message: "Send an addressId, a point (lat and lng) or a zone",
  });

// ---------- Schemas (validate with .parse) ----------

// Body of POST /api/orders: staff type in an order for a client (by phone, for example).
// The order starts as "new", because the client already agreed.
// priceUsd not sent -> the service reads the fee in zone_prices. That works only for a package between two
// zones with a price; otherwise priceUsd is required (400 PRICE_NEEDED).
// Same rules as the order form: a package needs a size, an errand needs items.
export const createOrder = z
  .object({
    clientId: bodyId,
    service: z.enum(ServiceType),
    pickup: orderPlace,
    dropoff: orderPlace,
    size: z.enum(ParcelSize).optional(),
    items: longTextOrder.optional(),
    recipientName: textOrder.optional(),
    recipientPhone: phoneSchema.optional(),
    notes: longTextOrder.optional(),
    priceUsd: priceUsd.optional(),
    codUsd: codUsd.optional(),
    codLbp: lbp("codLbp").optional(),
  })
  .strict()
  .refine((o) => o.service !== "package" || o.size !== undefined, {
    message: "size is required for a package",
    path: ["size"],
  })
  .refine((o) => o.service !== "errand" || o.items !== undefined, {
    message: "items is required for an errand (what to buy)",
    path: ["items"],
  });

// The order as our staff saw it when they tapped, sent with every status change and every price.
// If the status, the rider or the fee changed since, the change is refused (409 ORDER_CHANGED):
// a board left open must not undo what a colleague did meanwhile.
export const orderSeen = z
  .object({
    status: z.enum(OrderStatus),
    riderId: bodyId.nullable(),
    priceUsd: priceUsd.nullable(),
  })
  .strict();

// Body of POST /api/orders/:id/price: sets the fee of a quote and sends it to the client to confirm.
// Sending the same price again sends the message again.
// seen.priceUsd is the fee the board showed, priceUsd the new one.
export const setOrderPrice = z.object({ priceUsd, seen: orderSeen }).strict();

// Body of PATCH /api/orders/:id. The client, the service and the status are not changed here.
// The price of a quote is not changed here either: use /price, so the client is told.
// pickup / dropoff replace the whole place: a field left out of the new place becomes empty.
// Moving a place does not change the price: send priceUsd too if it should change.
// Send null to clear a field. The service refuses to clear a package's size or an errand's items.
export const updateOrder = z
  .object({
    pickup: orderPlace,
    dropoff: orderPlace,
    size: z.enum(ParcelSize).nullable(),
    items: longTextOrder.nullable(),
    recipientName: textOrder.nullable(),
    recipientPhone: phoneSchema.nullable(),
    notes: longTextOrder.nullable(),
    priceUsd: priceUsd,
    codUsd: codUsd.nullable(),
    codLbp: lbp("codLbp").nullable(),
  })
  .partial()
  .strict()
  .refine(notEmpty, notEmptyMessage);

// The steps a rider does on their page (/r/<token>). Our staff can do them too.
const pickedUpStep = z.object({ status: z.literal("picked_up") }).strict();
const deliveredStep = z
  .object({
    status: z.literal("delivered"),
    collectedUsd: collectedUsd.optional(),
    collectedLbp: lbp("collectedLbp").optional(),
  })
  .strict();
const failedStep = z.object({ status: z.literal("failed"), failReason: longTextOrder }).strict();

// Body of POST /api/rider-orders/:token/status
// The last step needs the rider's location, and a photo which is sent next to it (see riderOrder-route.ts)
export const riderStep = z.discriminatedUnion("status", [
  pickedUpStep,
  deliveredStep.extend({ location: proofLocation }).strict(),
  failedStep.extend({ location: proofLocation }).strict(),
]);

// Our staff have no photo to send, so they write why ("the rider's phone died")
const byStaff = { seen: orderSeen, noProofReason: longTextOrder };

// Body of POST /api/orders/:id/status: moves the order to its next status (see NEXT_STATUSES).
// What else must be sent depends on the new status. There is no "quote": an order never goes back to it.
// Taking an order back from its rider is not here: it has its own endpoint (/take-back).
export const changeOrderStatus = z.discriminatedUnion("status", [
  z.object({ status: z.literal("new"), seen: orderSeen }).strict(), // confirm a quote for the client
  z.object({ status: z.literal("assigned"), riderId: bodyId, seen: orderSeen }).strict(),
  pickedUpStep.extend({ seen: orderSeen }).strict(),
  deliveredStep.extend(byStaff).strict(),
  failedStep.extend(byStaff).strict(),
  z
    .object({
      status: z.literal("cancelled"),
      cancelReason: z.enum(CancelReason),
      cancelNote: longTextOrder.optional(),
      seen: orderSeen,
    })
    .strict()
    .refine((c) => c.cancelReason !== "other" || c.cancelNote !== undefined, {
      message: 'cancelNote is required when cancelReason is "other"',
      path: ["cancelNote"],
    }),
]);

// Body of POST /api/orders/:id/take-back: the order is "new" again and its rider's link stops working
export const takeBackOrder = z.object({ seen: orderSeen }).strict();

// Body of POST /api/orders/:id/retry: tries a failed order again. Our staff choose the fee of the second trip.
export const retryOrder = z.object({ priceUsd, seen: orderSeen }).strict();

// Query string: ?limit=20&offset=0&status=new&service=package&needsPrice=true&clientId=7&riderId=2&businessId=3&from=..&to=..
// needsPrice=true -> only the quotes waiting for our staff to set the fee.
// All filters optional. from (included) and to (not included) are about createdAt.
// Send them with a time zone (2026-12-11T00:00:00+02:00): a date alone means midnight in UTC, not in Beirut.
export const listOrder = paginationSchema
  .extend({
    status: z.enum(OrderStatus).optional(),
    service: z.enum(ServiceType).optional(),
    needsPrice: z.stringbool().optional(),
    clientId: urlId.optional(),
    riderId: urlId.optional(),
    businessId: urlId.optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((q) => !q.from || !q.to || q.from < q.to, { message: "from must be before to", path: ["from"] });

// Route params: /api/orders/:id  (params are strings, so coerce)
export const orderId = z.object({
  id: urlId,
});

// ---------- Types ----------

export type OrderPlaceInput = z.infer<typeof orderPlace>;
export type CreateOrderInput = z.infer<typeof createOrder>;
export type SetOrderPriceInput = z.infer<typeof setOrderPrice>;
export type UpdateOrderInput = z.infer<typeof updateOrder>;
export type ChangeOrderStatusInput = z.infer<typeof changeOrderStatus>;
export type OrderSeen = z.infer<typeof orderSeen>;
export type ListOrdersQuery = z.infer<typeof listOrder>;
export type OrderId = z.infer<typeof orderId>;

// A place as the API returns it (the pickup_... or dropoff_... columns of orders)
export type OrderPlace = {
  addressId: number | null;
  lat: number | null;
  lng: number | null;
  zone: string | null;
  areaId: number | null;
  building: string | null;
  floor: string | null;
  apartment: string | null;
  landmark: string | null;
  details: string | null;
};

// What the API returns to staff for an order. It has the rider's pay, so don't send it
// as it is to a business, a client or a rider.
// Dollars are strings ("3.00") to stay exact; pounds are BigInt, which json() sends as strings.
export type OrderSummary = {
  id: number;
  clientId: number | null;
  businessId: number | null;
  riderId: number | null;
  retryOfOrderId: number | null;
  service: ServiceType;
  status: OrderStatus;
  pickup: OrderPlace;
  dropoff: OrderPlace;
  size: ParcelSize | null;
  items: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  notes: string | null;
  priceUsd: string | null;
  codUsd: string | null;
  codLbp: bigint | null;
  collectedUsd: string | null;
  collectedLbp: bigint | null;
  riderPayPercent: number | null;
  riderPayUsd: string | null;
  failReason: string | null;
  noProofReason: string | null; // why our staff finished it without the rider's photo
  cancelReason: CancelReason | null;
  cancelNote: string | null;
  rating: number | null;
  createdAt: Date;
  stepChangedAt: Date;
  assignedAt: Date | null;
  pickedUpAt: Date | null;
  finishedAt: Date | null;
};

// With the names, for screens that show "Rana: Hamra -> Achrafieh, rider Ali"
export type OrderWithNames = OrderSummary & {
  client: { id: number; name: string | null; profileName: string | null; waId: string; language: Language | null } | null;
  rider: { id: number; name: string; phone: string } | null;
  pickupArea: { id: number; name: string } | null;
  dropoffArea: { id: number; name: string } | null;
};

// One line of the order's history. fromStatus is null on the first one.
export type OrderEventSummary = {
  id: number;
  type: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorType: ActorType;
  actorUserId: string | null;
  actorRiderId: number | null;
  actorName: string | null; // the staff member's or the rider's name. null for the client and the system
  createdAt: Date;
};

// GET /api/orders/:id -> the order with its history, oldest first, and the rider's proof once it is finished
export type OrderDetail = OrderWithNames & {
  retriedAsOrderId: number | null; // the order that tries this failed one again
  proof: ProofSummary | null;
  events: OrderEventSummary[];
};

// POST /api/orders/:id/price and /status -> the order, and whether the client got our WhatsApp message.
// clientTold: true = sent, false = it could not be sent (call the client), null = there was nothing to send.
// riderLink: only when the order was just given to a rider. It is the rider's private page for this order
// (/r/<token>). It is shown this once and can't be read again: give the order to the same rider again for a new one.
// The rider's private link, with the rider it was made for: the board shows them together,
// so the link can't be sent to another rider by mistake
export type RiderLink = { url: string; rider: { id: number; name: string; phone: string } };

export type OrderChanged = { order: OrderWithNames; clientTold: boolean | null; riderLink?: RiderLink };
