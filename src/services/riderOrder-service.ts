import { OrderAssignmentRepository } from "@/repository/orderAssignment-repository";
import { OrderRepository } from "@/repository/order-repository";
import { removeProofFile } from "@/lib/proof-files";
import { hashToken } from "@/services/order-service";
import { ProofService } from "@/services/proof-service";
import { WhatsappService } from "@/services/whatsapp-service";
import { ConflictException } from "@/exceptions/conflict-exception";
import { GoneException } from "@/exceptions/gone-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Language } from "@/app/generated/prisma/enums";
import { NEXT_STATUSES, riderStep, type OrderPlace, type OrderWithNames } from "@/types/order-type";
import { riderOrderToken, type AssignmentLink, type RiderOrderView, type RiderPlace } from "@/types/riderOrder-type";

// Loads the assignment behind a link, or throws when the rider can't use it any more:
//   404 -> no link has this token
//   410 ORDER_FINISHED -> the order was delivered or failed
//   410 LINK_STOPPED   -> cancelled, taken back, given to another rider, replaced by a new link, or expired
async function loadLink(params: unknown): Promise<AssignmentLink> {
  const { token } = riderOrderToken.parse(params);
  const link = await OrderAssignmentRepository.findByTokenHash(hashToken(token));
  if (!link) throw new NotFoundException("This link is not valid.");
  if (link.revokedReason === "FINISHED") throw new GoneException("This order is finished.", "ORDER_FINISHED");
  if (link.revokedAt || (link.expiresAt && link.expiresAt <= new Date())) {
    throw new GoneException("This link does not work any more.", "LINK_STOPPED");
  }
  return link;
}

async function loadOrder(id: number): Promise<OrderWithNames> {
  const order = await OrderRepository.findById(id);
  if (!order) throw new NotFoundException("This order does not exist.");
  return order;
}

// Fields are named one by one, so a new column of orders never reaches the rider by mistake
const toPlace = (place: OrderPlace, area: { name: string } | null): RiderPlace => ({
  lat: place.lat,
  lng: place.lng,
  zone: place.zone,
  areaName: area?.name ?? null,
  building: place.building,
  floor: place.floor,
  apartment: place.apartment,
  landmark: place.landmark,
  details: place.details,
});

const toView = (order: OrderWithNames, language: Language): RiderOrderView => ({
  orderId: order.id,
  language,
  status: order.status,
  service: order.service,
  pickup: toPlace(order.pickup, order.pickupArea),
  dropoff: toPlace(order.dropoff, order.dropoffArea),
  size: order.size,
  items: order.items,
  notes: order.notes,
  clientName: order.client ? (order.client.name ?? order.client.profileName) : null,
  clientPhone: order.client?.waId ?? null,
  recipientName: order.recipientName,
  recipientPhone: order.recipientPhone,
  priceUsd: order.priceUsd,
  codUsd: order.codUsd,
  codLbp: order.codLbp,
});

export class RiderOrderService {
  // GET /api/rider-orders/:token
  static async getByToken(params: unknown): Promise<RiderOrderView> {
    const link = await loadLink(params);
    return toView(await loadOrder(link.orderId), link.rider.language);
  }

  // POST /api/rider-orders/:token/status
  // assigned -> picked_up -> delivered or failed. The last two stop the link, and need a photo and the location.
  static async changeStatus(
    params: unknown,
    body: unknown,
    photo: Uint8Array | null = null,
    userAgent: string | null = null,
  ): Promise<RiderOrderView> {
    const link = await loadLink(params);
    const input = riderStep.parse(body);
    const order = await loadOrder(link.orderId);
    if (!NEXT_STATUSES[order.status].includes(input.status)) {
      throw new ConflictException(`This order is "${order.status}", so it can't become "${input.status}".`);
    }

    const by = { actorType: "RIDER", actorRiderId: link.riderId, assignmentId: link.id } as const;
    let done: boolean;
    if (input.status === "picked_up") {
      done = await OrderRepository.markPickedUp(order.id, by);
    } else {
      const { location, ...end } = input;
      // The photo first: when it can't be saved this throws, and the order stays "picked_up"
      const proof = await ProofService.save(order, location, photo, userAgent);
      // If this throws, the file stays: the database may have saved the row before the connection was lost
      done = await OrderRepository.finish(order.id, end, by, proof);
      if (!done) await removeProofFile(proof.file);
    }
    // Our staff changed the order meanwhile, or the rider tapped twice
    if (!done) throw new ConflictException("This order was changed meanwhile. Load it again.");
    const moved = await loadOrder(order.id);
    await WhatsappService.sendStep(input.status, moved); // never throws: the rider's step is saved already
    return toView(moved, link.rider.language);
  }
}
