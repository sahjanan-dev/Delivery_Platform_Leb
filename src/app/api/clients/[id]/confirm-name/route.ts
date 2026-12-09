// Next.js needs this file to create the URL /api/clients/:id/confirm-name
// The real code is in src/routes/client-route.ts
import { ClientRoute } from "@/routes/client-route";

export const POST = ClientRoute.confirmName;
