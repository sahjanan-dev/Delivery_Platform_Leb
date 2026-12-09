// Next.js needs this file to create the URL /api/client-phones/:id
// The real code is in src/routes/clientPhone-route.ts
import { ClientPhoneRoute } from "@/routes/clientPhone-route";

export const GET = ClientPhoneRoute.getById;
export const PATCH = ClientPhoneRoute.update;
export const DELETE = ClientPhoneRoute.delete;
