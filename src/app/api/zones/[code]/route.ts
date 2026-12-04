// Next.js needs this file to create the URL /api/zones/:code
// The real code is in src/routes/zone-route.ts
import { ZoneRoute } from "@/routes/zone-route";

export const GET = ZoneRoute.getByCode;
export const PATCH = ZoneRoute.update;
export const DELETE = ZoneRoute.delete;
