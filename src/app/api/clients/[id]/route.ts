// Next.js needs this file to create the URL /api/clients/:id
// The real code is in src/routes/client-route.ts
import { ClientRoute } from "@/routes/client-route";

export const GET = ClientRoute.getById;
export const PATCH = ClientRoute.update;
export const DELETE = ClientRoute.delete;
