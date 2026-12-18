// Next.js needs this file to create the URL /api/riders/:id
// The real code is in src/routes/rider-route.ts
import { RiderRoute } from "@/routes/rider-route";

export const GET = RiderRoute.getById;
export const PATCH = RiderRoute.update;
