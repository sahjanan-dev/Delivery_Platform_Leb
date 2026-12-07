import { AreaRepository } from "@/repository/area-repository";
import { ZoneRepository } from "@/repository/zone-repository";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Paginated } from "@/types/common";
import {
  areaCentroidFlag,
  areaId,
  areaNearestSchema,
  createArea,
  listArea,
  updateArea,
  type AreaNearest,
  type AreaSummary,
  type AreaWithCentroid,
} from "@/types/area-type";

const notFound = (id: number) => new NotFoundException(`No area found with the id ${id}.`);

// areas.zone is plain text, not a foreign key, so the database accepts any code.
// We check it here so an area can never point to a zone that does not exist.
// null / undefined = no zone (or not changing it), nothing to check.
async function ensureZoneExists(zone: string | null | undefined): Promise<void> {
  if (!zone) return;
  const found = await ZoneRepository.findByCode(zone);
  if (!found) throw new NotFoundException(`No zone found with the code "${zone}".`);
}

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
export class AreaService {
  // GET /api/areas?limit=20&offset=0&centroid=true
  static async list(query: unknown): Promise<Paginated<AreaSummary | AreaWithCentroid>> {
    const { limit, offset, centroid } = listArea.parse(query);
    const [data, total] = await Promise.all([
      centroid ? AreaRepository.findManyWithCentroid(limit, offset) : AreaRepository.findMany(limit, offset),
      AreaRepository.count(),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/areas/:id?centroid=true
  static async getById(params: unknown, query: unknown): Promise<AreaSummary | AreaWithCentroid> {
    const { id } = areaId.parse(params);
    const { centroid } = areaCentroidFlag.parse(query);
    const area = centroid ? await AreaRepository.findByIdWithCentroid(id) : await AreaRepository.findById(id);
    if (!area) throw notFound(id);
    return area;
  }

  // GET /api/areas/nearest?lat=..&lng=..&limit=5  (e.g. turn a WhatsApp location pin into an area)
  // An empty list is a normal answer (no areas yet), not an error.
  static async nearest(query: unknown): Promise<AreaNearest[]> {
    const { lat, lng, limit } = areaNearestSchema.parse(query);
    return AreaRepository.findNearest(lat, lng, limit);
  }

  // POST /api/areas
  static async create(body: unknown): Promise<AreaSummary> {
    const input = createArea.parse(body);
    await ensureZoneExists(input.zone);
    return AreaRepository.create(input);
  }

  // PATCH /api/areas/:id
  static async update(params: unknown, body: unknown): Promise<AreaSummary> {
    const { id } = areaId.parse(params);
    const input = updateArea.parse(body);
    await ensureZoneExists(input.zone);
    return AreaRepository.update(id, input);
  }

  // DELETE /api/areas/:id
  static async delete(params: unknown): Promise<void> {
    const { id } = areaId.parse(params);
    await AreaRepository.delete(id);
  }
}
