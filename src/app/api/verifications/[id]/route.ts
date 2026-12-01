// Next.js needs this file to create the URL /api/verifications/:id
// The real code is in src/routes/verification-route.ts
import { VerificationRoute } from "@/routes/verification-route";

export const GET = VerificationRoute.getById;
export const PATCH = VerificationRoute.update;
export const DELETE = VerificationRoute.delete;
