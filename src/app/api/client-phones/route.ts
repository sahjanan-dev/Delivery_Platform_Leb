// Next.js needs this file to create the URL /api/client-phones.
// The real code is in src/routes/clientPhone-route.ts
import { ClientPhoneRoute } from "@/routes/clientPhone-route";

export const GET = ClientPhoneRoute.list;
export const POST = ClientPhoneRoute.create;
