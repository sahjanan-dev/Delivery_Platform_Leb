import { randomUUID, timingSafeEqual } from "node:crypto";
import { VerificationRepository } from "@/repository/verification-repository";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { UnauthorizedException } from "@/exceptions/unauthorized-exception";
import { paginationSchema, type Paginated } from "@/types/common";
import {
  checkVerificationSchema,
  createVerificationSchema,
  updateVerificationSchema,
  verificationIdentifierSchema,
  verificationIdSchema,
  type SafeVerification,
} from "@/types/verification-types";

// Compare two codes in constant time, so an attacker can't guess a code
// letter by letter from how long the answer takes.
function sameValue(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

// Same message for "wrong code", "expired" and "no code at all",
// so the caller can't tell which one happened.
const invalidCode = () => new UnauthorizedException("This code is wrong or has expired. Please ask for a new one.");

// Every method takes raw input (unknown) and validates it with Zod .parse().
// A ZodError becomes a 400 in handleError().
export class VerificationService {
  // GET /api/verifications?limit=20&offset=0
  static async list(query: unknown): Promise<Paginated<SafeVerification>> {
    const { limit, offset } = paginationSchema.parse(query);
    const [data, total] = await Promise.all([
      VerificationRepository.findMany(limit, offset),
      VerificationRepository.count(),
    ]);
    return { data, pagination: { limit, offset, total } };
  }

  // GET /api/verifications/by-identifier?identifier=...
  static async listByIdentifier(query: unknown): Promise<SafeVerification[]> {
    const { identifier } = verificationIdentifierSchema.parse(query);
    return VerificationRepository.findByIdentifier(identifier);
  }

  // GET /api/verifications/:id
  static async getById(params: unknown): Promise<SafeVerification> {
    const { id } = verificationIdSchema.parse(params);
    const verification = await VerificationRepository.findById(id);
    if (!verification) {
      throw new NotFoundException(`No verification found with the id "${id}". It may have been used or deleted.`);
    }
    return verification;
  }

  // POST /api/verifications
  static async create(body: unknown): Promise<SafeVerification> {
    const input = createVerificationSchema.parse(body);
    return VerificationRepository.create({ id: randomUUID(), ...input });
  }

  // PATCH /api/verifications/:id  (e.g. send a new code, or give more time)
  static async update(params: unknown, body: unknown): Promise<SafeVerification> {
    const { id } = verificationIdSchema.parse(params);
    const input = updateVerificationSchema.parse(body);
    return VerificationRepository.update(id, input);
  }

  // POST /api/verifications/check  { identifier, value }
  // A code works only once: when it matches, it is deleted.
  static async check(body: unknown): Promise<void> {
    const { identifier, value } = checkVerificationSchema.parse(body);

    const secrets = await VerificationRepository.findActiveSecrets(identifier);
    const match = secrets.find((s) => sameValue(s.value, value));
    if (!match) throw invalidCode();

    // false = another request used this code a moment ago, or it just expired
    const used = await VerificationRepository.consume(match.id);
    if (!used) throw invalidCode();
  }

  // DELETE /api/verifications/:id
  static async delete(params: unknown): Promise<void> {
    const { id } = verificationIdSchema.parse(params);
    await VerificationRepository.delete(id);
  }

  // Cleanup job (cron): remove expired codes. Returns how many were removed.
  static async deleteExpired(): Promise<number> {
    return VerificationRepository.deleteExpired();
  }
}
