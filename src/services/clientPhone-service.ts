import { ClientPhoneRepository } from "@/repository/clientPhone-repository";
import { ClientRepository } from "@/repository/client-repository";
import { ConflictException } from "@/exceptions/conflict-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Paginated } from "@/types/common";
import {
  clientPhoneId,
  createClientPhone,
  listClientPhone,
  updateClientPhone,
  type ClientPhoneSummary,
} from "@/types/clientPhone-type";

const notFound = (id: number) => new NotFoundException(`No phone number found with the id ${id}.`);

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
// A number already saved (on any client) -> 409 from the repository (P2002).
export class ClientPhoneService {
  // GET /api/client-phones?limit=20&offset=0&clientId=7&kind=mobile
  static async list(query: unknown): Promise<Paginated<ClientPhoneSummary>> {
    const { limit, offset, ...filter } = listClientPhone.parse(query);
    const [data, total] = await Promise.all([
      ClientPhoneRepository.findMany(filter, limit, offset),
      ClientPhoneRepository.count(filter),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/client-phones/:id
  static async getById(params: unknown): Promise<ClientPhoneSummary> {
    const { id } = clientPhoneId.parse(params);
    const phone = await ClientPhoneRepository.findById(id);
    if (!phone) throw notFound(id);
    return phone;
  }

  // POST /api/client-phones
  // The client must exist and must not be erased: erase() deletes a client's phones as personal data,
  // so saving a new one afterwards would bring that data back.
  // The client's first number becomes primary on its own, so a client with numbers always has one.
  static async create(body: unknown): Promise<ClientPhoneSummary> {
    const input = createClientPhone.parse(body);
    const client = await ClientRepository.findById(input.clientId);
    if (!client) throw new NotFoundException(`No client found with the id ${input.clientId}.`);
    if (client.erasedAt) {
      throw new ConflictException("This client's personal data was erased, so no phone number can be saved for them.");
    }
    const isFirst = client.clientPhones.length === 0;
    return ClientPhoneRepository.create({ ...input, ...(isFirst && { isPrimary: true }) });
  }

  // PATCH /api/client-phones/:id
  // isPrimary: true -> the repository unsets the client's old primary in the same transaction.
  // isPrimary: false is refused: pick another number as primary instead (POST .../set-primary),
  // so the client is never left without a primary number by mistake.
  static async update(params: unknown, body: unknown): Promise<ClientPhoneSummary> {
    const { id } = clientPhoneId.parse(params);
    const input = updateClientPhone.parse(body);
    if (input.isPrimary === false) {
      throw new ConflictException("To change the primary number, set another number as primary instead.");
    }
    return ClientPhoneRepository.update(id, input);
  }

  // POST /api/client-phones/:id/set-primary
  static async setPrimary(params: unknown): Promise<ClientPhoneSummary> {
    const { id } = clientPhoneId.parse(params);
    return ClientPhoneRepository.setPrimary(id);
  }

  // DELETE /api/client-phones/:id
  // Deleting the primary number makes the client's oldest remaining number primary (if there is one).
  static async delete(params: unknown): Promise<void> {
    const { id } = clientPhoneId.parse(params);
    const phone = await ClientPhoneRepository.findById(id);
    if (!phone) throw notFound(id);
    await ClientPhoneRepository.delete(id);

    if (phone.isPrimary) {
      const [next] = await ClientPhoneRepository.findMany({ clientId: phone.clientId }, 1, 0);
      if (next) await ClientPhoneRepository.setPrimary(next.id);
    }
  }
}
