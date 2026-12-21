import { AddressRepository } from "@/repository/address-repository";
import { AreaRepository } from "@/repository/area-repository";
import { ClientRepository } from "@/repository/client-repository";
import { OrderRepository, type OrderPlace } from "@/repository/order-repository";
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
  setOrderPrice,
  updateOrder,
  type OrderChanged,
  type OrderDetail,
  type OrderPlaceInput,
  type OrderWithNames,
} from "@/types/order-type";

const notFound = (id: number) => new NotFoundException(`No order found with the id ${id}.`);

// Someone changed the order between our read and our write
const changedMeanwhile = (id: number) =>
  new ConflictException(`Order ${id} was changed by someone else meanwhile. Load it again and retry.`);

async function loadOrder(id: number): Promise<OrderWithNames> {
  const order = await OrderRepository.findById(id);
  if (!order) throw notFound(id);
  return order;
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
// The steps that need a rider (assigned, picked_up, delivered, failed) come with the rider module.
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
    const client = await ClientRepository.findById(input.clientId);
    if (!client) throw new NotFoundException(`No client found with the id ${input.clientId}.`);
    if (client.erasedAt) throw new ConflictException("This client's personal data was erased.");
    if (client.status === "blocked" || client.status === "do_not_deliver") {
      throw new ConflictException(`This client's status is "${client.status}", so no order can be made for them.`);
    }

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
    if (!(await OrderRepository.update(id, order.status, { ...fields, ...places }, actor.userId))) {
      throw changedMeanwhile(id);
    }
    await markAddressesUsed(places.pickup, places.dropoff);
    return loadOrder(id);
  }

  // POST /api/orders/:id/price: sets the fee of a quote and sends it to the client with a Confirm button
  static async setPrice(params: unknown, body: unknown, actor: StaffActor): Promise<OrderChanged> {
    const { id } = orderId.parse(params);
    const { priceUsd } = setOrderPrice.parse(body);
    if (!(await OrderRepository.setQuotePrice(id, priceUsd, actor.userId))) {
      const { status } = await loadOrder(id); // 404 when it does not exist
      throw new ConflictException(`Order ${id} is "${status}". Only the price of a quote can be set.`);
    }
    const order = await loadOrder(id);
    const clientTold =
      order.client && order.priceUsd
        ? await WhatsappService.sendStaffQuote(order.client.waId, order, order.priceUsd)
        : null;
    return { order, clientTold };
  }

  // POST /api/orders/:id/status
  //   new       -> confirms a quote for the client (they said yes by phone)
  //   cancelled -> cancels any open order, and tells the client
  static async changeStatus(params: unknown, body: unknown, actor: StaffActor): Promise<OrderChanged> {
    const { id } = orderId.parse(params);
    const input = changeOrderStatus.parse(body);
    const order = await loadOrder(id);

    if (!NEXT_STATUSES[order.status].includes(input.status)) {
      throw new ConflictException(`Order ${id} is "${order.status}", so it can't become "${input.status}".`);
    }

    if (input.status === "cancelled") {
      const { cancelReason, cancelNote } = input;
      if (!(await OrderRepository.cancelByStaff(id, order.status, { cancelReason, cancelNote }, actor.userId))) {
        throw changedMeanwhile(id);
      }
      const clientTold = order.client ? await WhatsappService.sendCancelled(order.client.waId, id) : null;
      return { order: await loadOrder(id), clientTold };
    }

    if (input.status === "new" && order.status === "quote") {
      if (order.priceUsd === null) throw new ConflictException(`Order ${id} has no price yet. Set it first.`);
      if (!(await OrderRepository.confirmByStaff(id, actor.userId))) throw changedMeanwhile(id);
      return { order: await loadOrder(id), clientTold: null };
    }

    throw new BadRequestException("The steps that need a rider are not available yet.", "NOT_AVAILABLE_YET");
  }
}
