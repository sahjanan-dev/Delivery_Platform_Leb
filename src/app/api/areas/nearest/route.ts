// Next.js needs this file to create the URL /api/areas/nearest
// (a fixed folder name wins over [id], so this is never read as an area id)
// The real code is in src/routes/area-route.ts
import { AreaRoute } from "@/routes/area-route";

export const GET = AreaRoute.nearest;
