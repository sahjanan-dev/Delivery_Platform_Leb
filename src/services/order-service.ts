import { createHash, randomBytes } from "node:crypto";
import { AddressRepository } from "@/repository/address-repository";
import { AreaRepository } from "@/repository/area-repository";
import { ClientRepository } from "@/repository/client-repository";
import { OrderRepository, type OrderPlace } from "@/repository/order-repository";
import { RiderRepository } from "@/repository/rider-repository";
import { ZoneRepository } from "@/repository/zone-repository";
import { ZonePriceRepository } from "@/repository/zonePrice-repository";
// whatsapp-service reaches this file through orderForm-service. That is fine: each uses the other only
// inside its functions.
import { WhatsappService } from "@/services/whatsapp-service";
import { BadRequestException } from "@/exceptions/bad-request-exception";
import { ConflictException } from "@/exceptions/conflict-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { ServiceType } from "@/app/generated/prisma/enums";
import type { StaffActor } from "@/types/actor-types";
import type { Paginated } from "@/types/common";
import {
  changeOrderStatus,
  createOrder,
  EDITABLE_STATUSES,
  listOrder,
  NEXT_STATUSES,
  orderId,
  retryOrder,
  setOrderPrice,
  takeBackOrder,
  updateOrder,
  type OrderChanged,
  type OrderDetail,
  type OrderPlaceInput,
  type OrderSeen,
  type OrderWithNames,
} from "@/types/order-type";

const notFound = (id: number) => new NotFoundException(`No order found with the id ${id}.`);

// Someone changed the order between our read and our write
const changedMeanwhile = (id: number) =>
  new ConflictException(`Order ${id} was changed by someone else meanwhile. Load it again and retry.`);

// Refuses a change made from an old screen: the board sends the status, rider and fee it showed.
// The repository checks them again in its WHERE, for a change that lands between this read and the write.
function checkSeen(order: OrderWithNames, seen: OrderSeen): void {
  const now: string[] = [];
  if (order.status !== seen.status) now.push(`it is "${order.status}"`);
  if (order.riderId !== seen.riderId) now.push(order.rider ? `its rider is ${order.rider.name}` : "it has no rider");
  if (!samePrice(order.priceUsd, seen.priceUsd)) now.push(`its fee is ${order.priceUsd ? `$${order.priceUsd}` : "not set"}`);
  if (now.length > 0) {
    throw new ConflictException(
      `Order ${order.id} was changed since you loaded it: now ${now.join(", ")}. Look at it again before you retry.`,
      "ORDER_CHANGED",
    );
  }
}

// "3" and "3.00" are the same fee
const samePrice = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Number(a) === Number(b));

// Someone changed the order between our read and our write, or since the board loaded it
const changedSinceSeen = (id: number) =>
  new ConflictException(
    `Order ${id} was changed by someone else meanwhile. Look at it again before you retry.`,
    "ORDER_CHANGED",
  );

// The rider's link holds the token, the database only its hash: someone who reads the database can't open the links
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// The rider's share of the fee, rounded to the cent: 3.00 at 80% -> "2.40". null when the order has no price yet.
// Worked out in cents so no float rounding shows up (0.1 + 0.2).
function riderShare(priceUsd: string | null, percent: number): string | null {
  if (priceUsd === null) return null;
  const cents = Math.round(Number(priceUsd) * 100);
  return (Math.round((cents * percent) / 100) / 100).toFixed(2);
}

async function loadOrder(id: number): Promise<OrderWithNames> {
  const order = await OrderRepository.findById(id);
  if (!order) throw notFound(id);
  return order;
}

// The client of a new order, or why no order can be made for them
async function loadOrderingClient(clientId: number) {
  const client = await ClientRepository.findById(clientId);
  if (!client) throw new NotFoundException(`No client found with the id ${clientId}.`);
  if (client.erasedAt) throw new ConflictException("This client's personal data was erased.");
  if (client.status === "blocked" || client.status === "do_not_deliver") {
    throw new ConflictException(`This client's status is "${client.status}", so no order can be made for them.`);
  }
  return client;
}

// The fee we can work out without our staff: only a package between two zones that have a price.
// null -> our staff must set it (Buy & bring, a point outside our zones, or no price for this trip).
export async function automaticPrice(
  service: ServiceType,
  fromZone: string | null | undefined,
  toZone: string | null | undefined,
): Promise<string | null> {
  if (service !== "package" || !fromZone || !toZone) return null;
  const price = await ZonePriceRepository.findByKey({ fromZone, toZone });
  return price?.priceUsd ?? null;
}

// Turns what staff sent into the place saved on the order:
//   1. addressId -> the client's saved address is copied, then the fields staff sent replace the copied ones
//   2. a point without a zone -> the zone that contains it (null when it is outside our zones)
//   3. a point without an area -> the nearest area
// When staff send a new point, the zone and area of the saved address are not used: they belong to the old point.
async function resolvePlace(input: OrderPlaceInput, clientId: number | null): Promise<OrderPlace> {
  let place: OrderPlace = input;
  if (input.addressId !== undefined) {
    const address = await AddressRepository.findById(input.addressId);
    if (!address || address.clientId !== clientId) {
      throw new NotFoundException(`This client has no address with the id ${input.addressId}.`);
    }
    const moved = input.lat !== undefined;
    place = {
      lat: address.lat === null ? null : Number(address.lat),
      lng: address.lng === null ? null : Number(address.lng),
      zone: moved ? null : address.zone,
      areaId: moved ? null : address.areaId,
      building: address.building,
      floor: address.floor,
      apartment: address.apartment,
      landmark: address.landmark,
      details: address.details,
      ...input,
    };
  }

  const { lat, lng } = place;
  if (lat == null || lng == null) return place;
  const [zone, nearest] = await Promise.all([
    place.zone ? null : ZoneRepository.findContaining(lat, lng),
    place.areaId ? [] : AreaRepository.findNearest(lat, lng, 1),
  ]);
  return { ...place, zone: place.zone ?? zone?.code ?? null, areaId: place.areaId ?? nearest[0]?.id ?? null };
}

// Moves the addresses the order used to the top of the client's list. The order is already saved,
// so a failure here is only logged.
async function markAddressesUsed(...places: (OrderPlace | undefined)[]): Promise<void> {
  for (const id of new Set(places.map((p) => p?.addressId))) {
    if (id == null) continue;
    await AddressRepository.touch(id).catch((err) => console.error(`[OrderService] address ${id}:`, err));
  }
}

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
export class OrderService {
  // GET /api/orders?limit=20&offset=0&status=new&needsPrice=true
  static async list(query: unknown): Promise<Paginated<OrderWithNames>> {
    const { limit, offset, ...filter } = listOrder.parse(query);
    const [data, total] = await Promise.all([
      OrderRepository.findMany(filter, limit, offset),
      OrderRepository.count(filter),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/orders/:id  (with its history)
  static async getById(params: unknown): Promise<OrderDetail> {
    const { id } = orderId.parse(params);
    const order = await OrderRepository.findDetail(id);
    if (!order) throw notFound(id);
    return order;
  }

  // POST /api/orders: staff type in an order the client already agreed to, so it starts as "new"
  static async create(body: unknown, actor: StaffActor): Promise<OrderWithNames> {
    const input = createOrder.parse(body);
    const client = await loadOrderingClient(input.clientId);

    const [pickup, dropoff] = await Promise.all([
      resolvePlace(input.pickup, client.id),
      resolvePlace(input.dropoff, client.id),
    ]);
    const priceUsd = input.priceUsd ?? (await automaticPrice(input.service, pickup.zone, dropoff.zone));
    if (priceUsd === null) {
      throw new BadRequestException("We can't work out the fee of this order. Send priceUsd.", "PRICE_NEEDED");
    }

    const id = await OrderRepository.createByStaff({ ...input, pickup, dropoff, priceUsd }, actor.userId);
    await markAddressesUsed(pickup, dropoff);
    return loadOrder(id);
  }

  // PATCH /api/orders/:id
  static async update(params: unknown, body: unknown, actor: StaffActor): Promise<OrderWithNames> {
    const { id } = orderId.parse(params);
    const input = updateOrder.parse(body);
    const order = await loadOrder(id);

    if (!EDITABLE_STATUSES.includes(order.status)) {
      throw new ConflictException(`Order ${id} is "${order.status}", so it can't be edited any more.`);
    }
    if (order.status === "quote" && input.priceUsd !== undefined) {
      throw new ConflictException(`Order ${id} is a quote: set its price with /price, so the client is told.`);
    }
    if (order.service === "package" && input.size === null) {
      throw new BadRequestException("A package needs a size.");
    }
    if (order.service === "errand" && input.items === null) {
      throw new BadRequestException("An errand needs items (what to buy).");
    }

    const { pickup, dropoff, ...fields } = input;
    const places = {
      ...(pickup && { pickup: await resolvePlace(pickup, order.clientId) }),
      ...(dropoff && { dropoff: await resolvePlace(dropoff, order.clientId) }),
    };
    // A new fee changes the rider's share too, at the percent copied when the order was given to them
    const riderPay =
      fields.priceUsd !== undefined && order.riderPayPercent !== null
        ? { riderPayUsd: riderShare(fields.priceUsd, order.riderPayPercent) }
        : {};
    if (!(await OrderRepository.update(id, order.status, { ...fields, ...riderPay, ...places }, actor.userId))) {
      throw changedMeanwhile(id);
    }
    await markAddressesUsed(places.pickup, places.dropoff);
    return loadOrder(id);
  }

  // POST /api/orders/:id/price  { priceUsd, seen }
  // Sets the fee of a quote and sends it to the client with a Confirm button. Refused when the board was old:
  // "Send again" there would put back the old fee, and the client could confirm it.
  static async setPrice(params: unknown, body: unknown, actor: StaffActor): Promise<OrderChanged> {
    const { id } = orderId.parse(params);
    const { priceUsd, seen } = setOrderPrice.parse(body);
    const before = await loadOrder(id);
    checkSeen(before, seen);
    if (before.status !== "quote") {
      throw new ConflictException(`Order ${id} is "${before.status}". Only the price of a quote can be set.`);
    }
    if (!(await OrderRepository.setQuotePrice(id, seen, priceUsd, actor.userId))) throw changedSinceSeen(id);
    const order = await loadOrder(id);
    const clientTold =
      order.client && order.priceUsd
        ? await WhatsappService.sendStaffQuote(order.client, order, order.priceUsd)
        : null;
    return { order, clientTold };
  }

  // POST /api/orders/:id/status   (every body has "seen": the order as the board showed it, see checkSeen)
  //   new       -> confirms a quote for the client (they said yes by phone), at the fee our staff saw
  //   assigned  -> gives the order to a rider (or another one) and returns the rider's new link
  //   picked_up, delivered, failed -> our staff do the rider's step for them
  //   cancelled -> cancels any open order, and tells the client
  // Taking an order back from its rider is takeBack below.
  // The client is told about each of the rider's steps on WhatsApp.
  static async changeStatus(params: unknown, body: unknown, actor: StaffActor): Promise<OrderChanged> {
    const { id } = orderId.parse(params);
    const { seen, ...input } = changeOrderStatus.parse(body);
    const order = await loadOrder(id);
    checkSeen(order, seen);

    if (!NEXT_STATUSES[order.status].includes(input.status)) {
      throw new ConflictException(`Order ${id} is "${order.status}", so it can't become "${input.status}".`);
    }

    if (input.status === "cancelled") {
      const { cancelReason, cancelNote } = input;
      if (!(await OrderRepository.cancelByStaff(id, seen, { cancelReason, cancelNote }, actor.userId))) {
        throw changedSinceSeen(id);
      }
      const clientTold = order.client ? await WhatsappService.sendCancelled(order.client, id) : null;
      return { order: await loadOrder(id), clientTold };
    }

    if (input.status === "new") {
      if (order.status !== "quote") {
        throw new ConflictException(`Order ${id} is "${order.status}". To take it back from its rider, use /take-back.`);
      }
      if (order.priceUsd === null) throw new ConflictException(`Order ${id} has no price yet. Set it first.`);
      if (!(await OrderRepository.confirmByStaff(id, seen, actor.userId))) throw changedSinceSeen(id);
      return { order: await loadOrder(id), clientTold: null };
    }

    if (input.status === "assigned") {
      const rider = await RiderRepository.findById(input.riderId);
      if (!rider) throw new NotFoundException(`No rider found with the id ${input.riderId}.`);
      if (!rider.active) throw new ConflictException(`${rider.name} is stopped (not active), so they can't get orders.`);

      // The same rider again (they lost the link, for example) keeps the percent this order already has.
      // Another rider gets their own percent.
      const riderPayPercent =
        order.riderId === rider.id && order.riderPayPercent !== null ? order.riderPayPercent : rider.payPercent;

      const appUrl = process.env.APP_URL;
      if (!appUrl) throw new Error("APP_URL is not set in .env");
      const token = randomBytes(32).toString("base64url");
      const assignmentId = await OrderRepository.assignRider(
        id,
        seen,
        {
          riderId: rider.id,
          riderPayPercent,
          riderPayUsd: riderShare(order.priceUsd, riderPayPercent),
          tokenHash: hashToken(token),
        },
        actor.userId,
      );
      if (assignmentId === null) throw changedSinceSeen(id);
      const riderLink = {
        url: `${appUrl.replace(/\/+$/, "")}/r/${token}`,
        rider: { id: rider.id, name: rider.name, phone: rider.phone }, // the rider this link was made for
      };
      const given = await loadOrder(id);
      // The same rider with a new link: nothing changed for the client
      const clientTold = order.riderId === rider.id ? null : await WhatsappService.sendStep("assigned", given);
      return { order: given, clientTold, riderLink };
    }

    // picked_up, delivered, failed: our staff do it for the rider (when the rider calls, for example).
    // The last two have no photo then, so the body must say why (noProofReason).
    const by = { actorType: "USER", actorUserId: actor.userId, seen } as const;
    const done =
      input.status === "picked_up"
        ? await OrderRepository.markPickedUp(id, by)
        : await OrderRepository.finish(id, input, by);
    if (!done) throw changedSinceSeen(id);
    const moved = await loadOrder(id);
    return { order: moved, clientTold: await WhatsappService.sendStep(input.status, moved) };
  }

  // POST /api/orders/:id/take-back  { seen }
  // An assigned or picked up order is "new" again, waiting for a rider, and the rider's link stops working.
  // Its own action, so a stale "Client agreed" (which also makes the order "new") can never do this.
  static async takeBack(params: unknown, body: unknown, actor: StaffActor): Promise<OrderChanged> {
    const { id } = orderId.parse(params);
    const { seen } = takeBackOrder.parse(body);
    const order = await loadOrder(id);
    checkSeen(order, seen);
    if (order.status !== "assigned" && order.status !== "picked_up") {
      throw new ConflictException(`Order ${id} is "${order.status}": no rider has it.`);
    }
    if (!(await OrderRepository.unassign(id, seen, actor.userId))) throw changedSinceSeen(id);
    return { order: await loadOrder(id), clientTold: null };
  }

  // POST /api/orders/:id/retry  { priceUsd, seen }
  // Tries a failed order again, once: a new order with the same details, waiting for a rider. The failed one stays as it
  // is, with its photo and its rider's pay. A second failure is tried again from the new order.
  static async retry(params: unknown, body: unknown, actor: StaffActor): Promise<OrderChanged> {
    const { id } = orderId.parse(params);
    const { priceUsd, seen } = retryOrder.parse(body);
    const failed = await loadOrder(id);
    checkSeen(failed, seen);
    if (failed.status !== "failed") {
      throw new ConflictException(`Order ${id} is "${failed.status}". Only a failed order can be tried again.`);
    }
    if (failed.clientId === null) throw new ConflictException(`Order ${id} has no client, so it can't be tried again.`);
    await loadOrderingClient(failed.clientId);

    const newId = await OrderRepository.createRetry(
      {
        retryOfOrderId: id,
        clientId: failed.clientId,
        service: failed.service,
        pickup: failed.pickup,
        dropoff: failed.dropoff,
        size: failed.size ?? undefined,
        items: failed.items ?? undefined,
        recipientName: failed.recipientName ?? undefined,
        recipientPhone: failed.recipientPhone ?? undefined,
        notes: failed.notes ?? undefined,
        codUsd: failed.codUsd ?? undefined,
        codLbp: failed.codLbp ?? undefined,
        priceUsd,
      },
      actor.userId,
    );
    if (newId === null) throw new ConflictException(`Order ${id} was already tried again.`, "ALREADY_RETRIED");
    const order = await loadOrder(newId);
    return { order, clientTold: await WhatsappService.sendRetry(order, id) };
  }
}
