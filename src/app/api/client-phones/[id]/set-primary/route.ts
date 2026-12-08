// Next.js needs this file to create the URL /api/client-phones/:id/set-primary
// The real code is in src/routes/clientPhone-route.ts
import { ClientPhoneRoute } from "@/routes/clientPhone-route";

export const POST = ClientPhoneRoute.setPrimary;
