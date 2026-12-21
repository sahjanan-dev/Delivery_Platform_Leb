// Next.js needs this file to create the URL /api/riders
// The real code is in src/routes/rider-route.ts
import { RiderRoute } from "@/routes/rider-route";

export const GET = RiderRoute.list;
export const POST = RiderRoute.create;
