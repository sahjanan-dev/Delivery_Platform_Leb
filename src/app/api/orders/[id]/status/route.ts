// Next.js needs this file to create the URL /api/orders/:id/status
// The real code is in src/routes/order-route.ts
import { OrderRoute } from "@/routes/order-route";

export const POST = OrderRoute.changeStatus;
