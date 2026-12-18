// Next.js needs this file to create the URL /api/rider-orders/:token
// The real code is in src/routes/riderOrder-route.ts
import { RiderOrderRoute } from "@/routes/riderOrder-route";

export const GET = RiderOrderRoute.getByToken;
