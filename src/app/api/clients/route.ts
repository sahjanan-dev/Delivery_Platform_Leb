// Next.js needs this file to create the URL /api/clients.
// The real code is in src/routes/client-route.ts
import { ClientRoute } from "@/routes/client-route";

export const GET = ClientRoute.list;
export const POST = ClientRoute.create;
