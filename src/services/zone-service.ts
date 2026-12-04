import { ZoneRepository } from "@/repository/zone-repository";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Paginated } from "@/types/common";
import {
  createZoneSchema,
  listZonesSchema,
  updateZoneSchema,
  zoneCodeSchema,
  zoneGeometryFlagSchema,
  zoneLookupSchema,
  type ZoneSummary,
  type ZoneWithGeometry,
} from "@/types/zone-types";

const notFound = (code: string) => new NotFoundException(`No zone found with the code "${code}".`);

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
export class ZoneService {
  // GET /api/zones?limit=20&offset=0&geometry=true
  static async list(query: unknown): Promise<Paginated<ZoneSummary | ZoneWithGeometry>> {
    const { limit, offset, geometry } = listZonesSchema.parse(query);
    const [data, total] = await Promise.all([
      geometry ? ZoneRepository.findManyWithGeometry(limit, offset) : ZoneRepository.findMany(limit, offset),
      ZoneRepository.count(),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/zones/:code?geometry=true
  static async getByCode(params: unknown, query: unknown): Promise<ZoneSummary | ZoneWithGeometry> {
    const { code } = zoneCodeSchema.parse(params);
    const { geometry } = zoneGeometryFlagSchema.parse(query);
    const zone = geometry ? await ZoneRepository.findByCodeWithGeometry(code) : await ZoneRepository.findByCode(code);
    if (!zone) throw notFound(code);
    return zone;
  }

  // GET /api/zones/lookup?lat=..&lng=..  (e.g. turn a WhatsApp location pin into a zone)
  static async lookup(query: unknown): Promise<ZoneSummary> {
    const { lat, lng } = zoneLookupSchema.parse(query);
    const zone = await ZoneRepository.findContaining(lat, lng);
    if (!zone) throw new NotFoundException("This location is outside every delivery zone.");
    return zone;
  }

  // POST /api/zones
  static async create(body: unknown): Promise<ZoneSummary> {
    const input = createZoneSchema.parse(body);
    return ZoneRepository.create(input);
  }

  // PATCH /api/zones/:code
  static async update(params: unknown, body: unknown): Promise<ZoneSummary> {
    const { code } = zoneCodeSchema.parse(params);
    const input = updateZoneSchema.parse(body);
    return ZoneRepository.update(code, input);
  }

  // DELETE /api/zones/:code
  static async delete(params: unknown): Promise<void> {
    const { code } = zoneCodeSchema.parse(params);
    await ZoneRepository.delete(code);
  }
}
