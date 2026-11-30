// Next.js needs this file to create the URL /api/sessions/:id
// The real code is in src/routes/session-route.ts
import { SessionRoute } from "@/routes/session-route";

export const GET = SessionRoute.getById;
export const DELETE = SessionRoute.revoke;
