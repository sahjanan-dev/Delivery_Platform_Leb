// Next.js needs this file to create the URL /api/zones/lookup
// (a fixed folder name wins over [code], so this is never read as a zone code)
// The real code is in src/routes/zone-route.ts
import { ZoneRoute } from "@/routes/zone-route";

export const GET = ZoneRoute.lookup;
