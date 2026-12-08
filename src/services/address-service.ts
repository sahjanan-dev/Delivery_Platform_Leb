import { AddressRepository } from "@/repository/address-repository";
import { ClientRepository } from "@/repository/client-repository";
import { ZoneRepository } from "@/repository/zone-repository";
import { ConflictException } from "@/exceptions/conflict-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Paginated } from "@/types/common";
import {
  addressId,
  createAddress,
  listAddress,
  updateAddress,
  type AddressSummary,
  type AddressWithPlace,
} from "@/types/address-type";

const notFound = (id: number) => new NotFoundException(`No address found with the id ${id}.`);

// When a new address has a point but no zone, look up the zone that contains the point.
// No zone covers the point -> the address is saved without a zone (it is not an error).
async function zoneForPoint(lat: string, lng: string): Promise<string | null> {
  const zone = await ZoneRepository.findContaining(Number(lat), Number(lng));
  return zone?.code ?? null;
}

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
// clientId is checked by create() first; zone and areaId are real foreign keys,
// so the repository turns a missing one into a 404.
export class AddressService {
  // GET /api/addresses?limit=20&offset=0&clientId=7&zone=BEI&areaId=3
  static async list(query: unknown): Promise<Paginated<AddressWithPlace>> {
    const { limit, offset, ...filter } = listAddress.parse(query);
    const [data, total] = await Promise.all([
      AddressRepository.findMany(filter, limit, offset),
      AddressRepository.count(filter),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/addresses/:id
  static async getById(params: unknown): Promise<AddressWithPlace> {
    const { id } = addressId.parse(params);
    const address = await AddressRepository.findById(id);
    if (!address) throw notFound(id);
    return address;
  }

  // POST /api/addresses
  // zone not sent (undefined) + a point -> the zone is filled in from the point.
  // zone: null means "no zone" on purpose, so it is left empty.
  // The client must exist and must not be erased: erase() deletes a client's addresses as personal data,
  // so saving a new one afterwards would bring that data back.
  static async create(body: unknown): Promise<AddressSummary> {
    const input = createAddress.parse(body);
    const client = await ClientRepository.findById(input.clientId);
    if (!client) throw new NotFoundException(`No client found with the id ${input.clientId}.`);
    if (client.erasedAt) {
      throw new ConflictException("This client's personal data was erased, so no address can be saved for them.");
    }
    if (input.zone === undefined && input.lat && input.lng) {
      input.zone = await zoneForPoint(input.lat, input.lng);
    }
    return AddressRepository.create(input);
  }

  // PATCH /api/addresses/:id
  // The zone is NOT recomputed when the point moves: send zone too if it should change.
  static async update(params: unknown, body: unknown): Promise<AddressSummary> {
    const { id } = addressId.parse(params);
    const input = updateAddress.parse(body);
    return AddressRepository.update(id, input);
  }

  // Called by the order flow when an order uses this address (not an HTTP endpoint),
  // so the address moves to the top of the client's list.
  static async markUsed(id: number): Promise<void> {
    await AddressRepository.touch(id);
  }

  // DELETE /api/addresses/:id
  static async delete(params: unknown): Promise<void> {
    const { id } = addressId.parse(params);
    await AddressRepository.delete(id);
  }
}
