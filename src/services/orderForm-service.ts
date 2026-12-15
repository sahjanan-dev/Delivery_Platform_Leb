import { createHash, randomBytes } from "node:crypto";
import { OrderFormRepository } from "@/repository/orderForm-repository";
import { OrderRepository, type OrderPlace } from "@/repository/order-repository";
import { ZoneRepository } from "@/repository/zone-repository";
import { ZonePriceRepository } from "@/repository/zonePrice-repository";
import { AreaRepository } from "@/repository/area-repository";
import { WhatsappService } from "@/services/whatsapp-service";
import { BadRequestException } from "@/exceptions/bad-request-exception";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { GoneException } from "@/exceptions/gone-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { ServiceType } from "@/app/generated/prisma/enums";
import type { ClientSummary } from "@/types/client-type";
import {
  orderFormToken,
  submitOrderForm,
  type OrderFormPlace,
  type OrderFormQuote,
  type OrderFormLink,
  type OrderFormView,
  type OrderFormWithClient,
} from "@/types/orderForm-type";

// The private link the bot sends on WhatsApp ("Fill in the order").
// Needs in .env:
//   APP_URL -> the public address of this app, e.g. https://example.com

// How long a link works. The bot's message says it too.
export const LINK_HOURS = 3;

// The link holds the token, the database only its hash: someone who reads the database can't open the links.
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// Loads the form behind a link, or throws when the client can't fill it in:
//   404 -> no form has this token
//   410 -> already submitted, or expired
//   403 -> the client is blocked, inactive or do-not-deliver
async function loadOpenForm(params: unknown): Promise<OrderFormWithClient> {
  const { token } = orderFormToken.parse(params);
  const form = await OrderFormRepository.findByTokenHash(hashToken(token));
  if (!form) throw new NotFoundException("This link is not valid.");
  if (form.submittedAt) throw new GoneException("You already sent this form.", "FORM_SUBMITTED");
  if (form.expiresAt <= new Date()) {
    throw new GoneException("This link has expired. Please ask for a new one on WhatsApp.", "FORM_EXPIRED");
  }
  if (form.client.status !== "active") {
    throw new ForbiddenException("You can't place an order right now. Please contact us.");
  }
  return form;
}

// Works out where a point is: the zone that contains it (needed for the price) and the nearest area
// (its name is shown to the client; null only when there are no areas at all).
async function locate(
  place: OrderFormPlace,
  side: "PICKUP" | "DROPOFF",
): Promise<{ data: OrderPlace; areaName: string | null }> {
  const [zone, nearest] = await Promise.all([
    ZoneRepository.findContaining(place.lat, place.lng),
    AreaRepository.findNearest(place.lat, place.lng, 1),
  ]);
  if (!zone) {
    const where = side === "PICKUP" ? "pickup" : "drop-off";
    throw new BadRequestException(
      `We don't deliver to this ${where} point yet. Please move the pin.`,
      `${side}_OUTSIDE_ZONES`,
    );
  }
  const area = nearest[0] ?? null;
  return { data: { ...place, zone: zone.code, areaId: area?.id ?? null }, areaName: area?.name ?? null };
}

export class OrderFormService {
  // Called by the WhatsApp bot (not an HTTP endpoint): makes a new link for this client.
  // The token is only known here: once the link is sent it can't be read again from the database.
  static async createLink(
    client: Pick<ClientSummary, "id" | "language">,
    service: ServiceType,
  ): Promise<OrderFormLink> {
    const appUrl = process.env.APP_URL;
    if (!appUrl) throw new Error("APP_URL is not set in .env");

    const token = randomBytes(32).toString("base64url");
    const form = await OrderFormRepository.create({
      clientId: client.id,
      service,
      language: client.language ?? "en",
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + LINK_HOURS * 60 * 60 * 1000),
    });
    return { url: `${appUrl.replace(/\/+$/, "")}/o/${token}`, expiresAt: form.expiresAt };
  }

  // GET /api/order-forms/:token
  static async getByToken(params: unknown): Promise<OrderFormView> {
    const form = await loadOpenForm(params);
    return {
      service: form.service,
      language: form.language,
      clientName: form.client.name ?? form.client.profileName,
      expiresAt: form.expiresAt,
    };
  }

  // POST /api/order-forms/:token/submit
  // Steps 1-3 only read: if one fails nothing is saved and the client can fix the form and send it again.
  //   1. the token (404 / 410 / 403), then the body, with the rules of the form's service (400)
  //   2. the zone and nearest area of both points (400 PICKUP_/DROPOFF_OUTSIDE_ZONES)
  //   3. the fee from the pickup zone to the dropoff zone (400 NO_PRICE)
  //   4. one transaction: form submitted + order "quote" + first event (410 if another submit won)
  //   5. the quote on WhatsApp with a Confirm button (quoteSent false if it failed: the order stays)
  static async submit(params: unknown, body: unknown): Promise<OrderFormQuote> {
    const form = await loadOpenForm(params);
    const input = submitOrderForm[form.service].parse(body);

    const [pickup, dropoff] = await Promise.all([locate(input.pickup, "PICKUP"), locate(input.dropoff, "DROPOFF")]);

    const price = await ZonePriceRepository.findByKey({ fromZone: pickup.data.zone, toZone: dropoff.data.zone });
    if (!price) {
      throw new BadRequestException(
        "We don't have a price for this trip yet. Please contact us on WhatsApp.",
        "NO_PRICE",
      );
    }

    const orderId = await OrderRepository.createQuote({
      orderFormId: form.id,
      clientId: form.clientId,
      service: form.service,
      pickup: pickup.data,
      dropoff: dropoff.data,
      size: input.size,
      items: input.items,
      recipientName: input.recipientName,
      recipientPhone: input.recipientPhone,
      notes: input.notes,
      priceUsd: price.priceUsd,
    });
    // null -> between loadOpenForm and now, another submit won or the link expired
    if (orderId === null) {
      if (form.expiresAt <= new Date()) {
        throw new GoneException("This link has expired. Please ask for a new one on WhatsApp.", "FORM_EXPIRED");
      }
      throw new GoneException("You already sent this form.", "FORM_SUBMITTED");
    }

    const quote: Omit<OrderFormQuote, "quoteSent"> = {
      orderId,
      status: "quote",
      service: form.service,
      size: input.size ?? null,
      pickupArea: pickup.areaName,
      dropoffArea: dropoff.areaName,
      priceUsd: price.priceUsd,
    };
    const quoteSent = await WhatsappService.sendQuote(form.client.waId, quote);
    return { ...quote, quoteSent };
  }
}
