// Next.js needs this file to create the URL /api/order-forms/:token/submit
// The real code is in src/routes/orderForm-route.ts
import { OrderFormRoute } from "@/routes/orderForm-route";

export const POST = OrderFormRoute.submit;
