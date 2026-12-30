import { ClientRepository } from "@/repository/client-repository";
import { ProofService } from "@/services/proof-service";
import { AreaRepository } from "@/repository/area-repository";
import { ConflictException } from "@/exceptions/conflict-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Paginated } from "@/types/common";
import {
  clientId,
  clientWaId,
  createClient,
  listClient,
  updateClient,
  type ClientSummary,
  type ClientWithPhones,
} from "@/types/client-type";

const notFound = (id: number) => new NotFoundException(`No client found with the id ${id}.`);

// clients.area_id is a plain Int column, not a foreign key, so the database accepts any number.
// We check it here so a client can never point to an area that does not exist.
// null / undefined = no area (or not changing it), nothing to check.
async function ensureAreaExists(areaId: number | null | undefined): Promise<void> {
  if (!areaId) return;
  const found = await AreaRepository.findById(areaId);
  if (!found) throw new NotFoundException(`No area found with the id ${areaId}.`);
}

// Loads the client or throws 404. An erased client is refused (409) when it would be changed:
// its personal data was removed on purpose and must not come back.
async function loadEditable(id: number): Promise<ClientWithPhones> {
  const client = await ClientRepository.findById(id);
  if (!client) throw notFound(id);
  if (client.erasedAt) {
    throw new ConflictException("This client's personal data was erased, so the client can't be changed.");
  }
  return client;
}

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
export class ClientService {
  // GET /api/clients?limit=20&offset=0&status=active&source=whatsapp&areaId=3&search=ali&includeErased=false
  static async list(query: unknown): Promise<Paginated<ClientSummary>> {
    const { limit, offset, ...filter } = listClient.parse(query);
    const [data, total] = await Promise.all([
      ClientRepository.findMany(filter, limit, offset),
      ClientRepository.count(filter),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/clients/:id
  static async getById(params: unknown): Promise<ClientWithPhones> {
    const { id } = clientId.parse(params);
    const client = await ClientRepository.findById(id);
    if (!client) throw notFound(id);
    return client;
  }

  // GET /api/clients/by-wa/:waId
  static async getByWaId(params: unknown): Promise<ClientWithPhones> {
    const { waId } = clientWaId.parse(params);
    const client = await ClientRepository.findByWaId(waId);
    if (!client) throw new NotFoundException(`No client found with the WhatsApp id "${waId}".`);
    return client;
  }

  // POST /api/clients
  // A waId that is already used -> 409 from the repository (P2002).
  // marketingConsentAt is filled in when the client gave an answer (true or false).
  static async create(body: unknown): Promise<ClientSummary> {
    const input = createClient.parse(body);
    await ensureAreaExists(input.areaId);
    const consentGiven = input.marketingConsent !== undefined && input.marketingConsent !== null;
    return ClientRepository.create({
      ...input,
      ...(consentGiven && { marketingConsentAt: new Date() }),
    });
  }

  // PATCH /api/clients/:id
  // - marketingConsent changed -> marketingConsentAt moves to now (or null when the answer is cleared)
  // - name changed -> nameConfirmedAt goes back to null: the new name has not been confirmed yet
  static async update(params: unknown, body: unknown): Promise<ClientSummary> {
    const { id } = clientId.parse(params);
    const input = updateClient.parse(body);
    const current = await loadEditable(id);
    await ensureAreaExists(input.areaId);

    const consentChanged =
      input.marketingConsent !== undefined && input.marketingConsent !== current.marketingConsent;
    const nameChanged = input.name !== undefined && input.name !== current.name;

    return ClientRepository.update(id, {
      ...input,
      ...(consentChanged && { marketingConsentAt: input.marketingConsent === null ? null : new Date() }),
      ...(nameChanged && { nameConfirmedAt: null }),
    });
  }

  // POST /api/clients/:id/confirm-name
  // The client confirmed the name we have for them (usually on WhatsApp).
  static async confirmName(params: unknown): Promise<ClientSummary> {
    const { id } = clientId.parse(params);
    const current = await loadEditable(id);
    if (!current.name) {
      throw new ConflictException("This client has no name yet, so there is nothing to confirm.");
    }
    return ClientRepository.update(id, { nameConfirmedAt: new Date() });
  }

  // POST /api/clients/:id/erase
  // Removes the client's personal data (phones, addresses and delivery photos too) but keeps the row for past orders.
  // Erasing a client that was already erased does nothing new and returns it as it is.
  static async erase(params: unknown): Promise<ClientSummary> {
    const { id } = clientId.parse(params);
    const current = await ClientRepository.findById(id);
    if (!current) throw notFound(id);
    if (current.erasedAt) return current; // its phones were deleted, so clientPhones is []
    const erased = await ClientRepository.erase(id);
    await ProofService.removeForgottenFiles();
    return erased;
  }

  // DELETE /api/clients/:id
  // Only for clients without orders (made by mistake or test data): the repository answers 409 otherwise.
  static async delete(params: unknown): Promise<void> {
    const { id } = clientId.parse(params);
    await ClientRepository.delete(id);
  }
}
