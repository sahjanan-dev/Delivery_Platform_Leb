import { ZonePriceRepository } from "@/repository/zonePrice-repository";
import { ZoneRepository } from "@/repository/zone-repository";
import { ConflictException } from "@/exceptions/conflict-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Paginated } from "@/types/common";
import {
  createZonePriceSchema,
  listZonePricesSchema,
  updateZonePriceSchema,
  zonePriceKeySchema,
  type ZonePriceSummary,
  type ZonePriceWithZones,
} from "@/types/zonePrice-type";

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
export class ZonePriceService {
  // GET /api/zone-prices?limit=20&offset=0&fromZone=..&toZone=..
  static async list(query: unknown): Promise<Paginated<ZonePriceWithZones>> {
    const { limit, offset, fromZone, toZone } = listZonePricesSchema.parse(query);
    const filter = { fromZone, toZone };
    const [data, total] = await Promise.all([
      ZonePriceRepository.findMany(filter, limit, offset),
      ZonePriceRepository.count(filter),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/zone-prices/:fromZone/:toZone  (the delivery fee for one trip)
  static async getByKey(params: unknown): Promise<ZonePriceWithZones> {
    const key = zonePriceKeySchema.parse(params);
    const price = await ZonePriceRepository.findByKey(key);
    if (!price) throw new NotFoundException(`No price found from zone "${key.fromZone}" to zone "${key.toZone}".`);
    return price;
  }

  // POST /api/zone-prices
  // Both zones are checked first so the error says exactly which code is wrong.
  static async create(body: unknown): Promise<ZonePriceSummary> {
    const input = createZonePriceSchema.parse(body);
    const [from, to] = await Promise.all([
      ZoneRepository.findByCode(input.fromZone),
      ZoneRepository.findByCode(input.toZone),
    ]);
    if (!from) throw new NotFoundException(`No zone found with the code "${input.fromZone}" (fromZone).`);
    if (!to) throw new NotFoundException(`No zone found with the code "${input.toZone}" (toZone).`);
    return ZonePriceRepository.create(input);
  }

  // PATCH /api/zone-prices/:fromZone/:toZone  { priceUsd, seen: { priceUsd } }
  // Orders keep the fee they were made with: only the next ones get the new price.
  static async update(params: unknown, body: unknown): Promise<ZonePriceSummary> {
    const key = zonePriceKeySchema.parse(params);
    const { priceUsd, seen } = updateZonePriceSchema.parse(body);
    const saved = await ZonePriceRepository.update(key, seen.priceUsd, priceUsd);
    if (saved) return saved;

    const now = await ZonePriceService.getByKey(key); // 404 when there is no price
    throw new ConflictException(
      `Another admin changed this price meanwhile: it is $${now.priceUsd} now. Look at it again before you retry.`,
      "PRICE_CHANGED",
    );
  }

  // DELETE /api/zone-prices/:fromZone/:toZone
  static async delete(params: unknown): Promise<void> {
    const key = zonePriceKeySchema.parse(params);
    await ZonePriceRepository.delete(key);
  }
}
