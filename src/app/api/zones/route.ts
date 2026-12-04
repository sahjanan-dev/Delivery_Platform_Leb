// Next.js needs this file to create the URL /api/zones.
// The real code is in src/routes/zone-route.ts
import { ZoneRoute } from "@/routes/zone-route";

export const GET = ZoneRoute.list;
export const POST = ZoneRoute.create;
