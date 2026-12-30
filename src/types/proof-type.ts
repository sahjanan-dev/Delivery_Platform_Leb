import { z } from "zod";
import type { ProofKind } from "@/app/generated/prisma/enums";

// The proof of a delivery (delivery_proofs): the photo the rider takes at the door, with their location and the time.
// Every order a rider finishes has one, "delivered" or "failed". When our staff finish an order for the rider there is
// no photo: they must write why (orders.no_proof_reason).

// ---------- Schemas (validate with .parse) ----------

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // the page sends about 300 KB

// Where the phone was when the photo was taken, sent with the rider's last step
export const proofLocation = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).max(10_000_000).optional(), // the phone's own estimate of its error
    deviceTime: z.iso.datetime().transform((v) => new Date(v)).optional(), // the phone's clock, which can be wrong
  })
  .strict();

// ---------- Types ----------

export type ProofLocation = z.infer<typeof proofLocation>;

// One row of delivery_proofs, without the ids of the order and the rider
export type NewProof = {
  file: string;
  sha256: string;
  bytes: number;
  lat: number;
  lng: number;
  accuracyM: number | null;
  deviceTime: Date | null;
  distanceM: number | null;
  userAgent: string | null;
};

// What our staff get with the order. The photo itself is at GET /api/orders/:id/proof.
export type ProofSummary = {
  kind: ProofKind;
  takenAt: Date; // our server's clock, when the photo arrived
  deviceTime: Date | null; // the phone's clock, when it was taken
  lat: number;
  lng: number;
  accuracyM: number | null;
  distanceM: number | null; // from the drop-off, null when the order has no point there
  hasPhoto: boolean; // false once the client's personal data was erased
};
