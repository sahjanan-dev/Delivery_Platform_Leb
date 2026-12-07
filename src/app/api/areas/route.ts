// Next.js needs this file to create the URL /api/areas.
// The real code is in src/routes/area-route.ts
import { AreaRoute } from "@/routes/area-route";

export const GET = AreaRoute.list;
export const POST = AreaRoute.create;
