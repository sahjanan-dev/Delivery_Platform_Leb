// Next.js needs this file to create the URL /api/orders
// The real code is in src/routes/order-route.ts
import { OrderRoute } from "@/routes/order-route";

export const GET = OrderRoute.list;
export const POST = OrderRoute.create;
