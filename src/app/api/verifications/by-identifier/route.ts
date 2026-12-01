// Next.js needs this file to create the URL /api/verifications/by-identifier
// The real code is in src/routes/verification-route.ts
import { VerificationRoute } from "@/routes/verification-route";

export const GET = VerificationRoute.listByIdentifier;
