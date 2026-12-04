// Next.js needs this file to create the URL /api/zone-prices.
// The real code is in src/routes/zonePrice-route.ts
import { ZonePriceRoute } from "@/routes/zonePrice-route";

export const GET = ZonePriceRoute.list;
export const POST = ZonePriceRoute.create;
