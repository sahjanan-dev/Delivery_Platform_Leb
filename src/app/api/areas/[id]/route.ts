// Next.js needs this file to create the URL /api/areas/:id
// The real code is in src/routes/area-route.ts
import { AreaRoute } from "@/routes/area-route";

export const GET = AreaRoute.getById;
export const PATCH = AreaRoute.update;
export const DELETE = AreaRoute.delete;
