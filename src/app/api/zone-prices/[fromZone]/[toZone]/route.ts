// Next.js needs this file to create the URL /api/zone-prices/:fromZone/:toZone
// The real code is in src/routes/zonePrice-route.ts
import { ZonePriceRoute } from "@/routes/zonePrice-route";

export const GET = ZonePriceRoute.getByKey;
export const PATCH = ZonePriceRoute.update;
export const DELETE = ZonePriceRoute.delete;
