import { RiderRepository } from "@/repository/rider-repository";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Paginated } from "@/types/common";
import {
  createRider,
  listRider,
  riderId,
  updateRider,
  type RiderSummary,
  type RiderWithLoad,
} from "@/types/rider-type";

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
export class RiderService {
  // GET /api/riders?limit=20&offset=0&active=true&search=ali
  static async list(query: unknown): Promise<Paginated<RiderWithLoad>> {
    const { limit, offset, ...filter } = listRider.parse(query);
    const [data, total] = await Promise.all([
      RiderRepository.findMany(filter, limit, offset),
      RiderRepository.count(filter),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/riders/:id
  static async getById(params: unknown): Promise<RiderWithLoad> {
    const { id } = riderId.parse(params);
    const rider = await RiderRepository.findById(id);
    if (!rider) throw new NotFoundException(`No rider found with the id ${id}.`);
    return rider;
  }

  // POST /api/riders
  static async create(body: unknown): Promise<RiderSummary> {
    return RiderRepository.create(createRider.parse(body));
  }

  // PATCH /api/riders/:id
  // Stopping a rider (active: false) does not take their open orders away: the dispatcher gives those
  // to another rider on the order board.
  static async update(params: unknown, body: unknown): Promise<RiderSummary> {
    const { id } = riderId.parse(params);
    return RiderRepository.update(id, updateRider.parse(body));
  }
}
