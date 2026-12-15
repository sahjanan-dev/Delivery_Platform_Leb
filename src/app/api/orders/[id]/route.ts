// Next.js needs this file to create the URL /api/orders/:id
// The real code is in src/routes/order-route.ts
import { OrderRoute } from "@/routes/order-route";

export const GET = OrderRoute.getById;
export const PATCH = OrderRoute.update;
