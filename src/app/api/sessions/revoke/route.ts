// Next.js needs this file to create the URL /api/sessions/revoke
// The real code is in src/routes/session-route.ts
import { SessionRoute } from "@/routes/session-route";

export const POST = SessionRoute.revokeAllForUser;
