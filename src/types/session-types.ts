import type { Role } from "@/app/generated/prisma/enums";

// What /api/sessions returns. Request schemas are in session-route-types.ts.
// Dates are ISO strings (that is what the client gets over JSON).

// ---------- Types ----------

// One session. Session.token is NEVER returned: it is the login itself.
export type SessionDto = {
  id: string;
  userId: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  impersonatedBy: string | null;
  isCurrent: boolean; // the session making this request
  isExpired: boolean;
};

// Admin list: a session plus who it belongs to.
// GET /api/sessions returns Paginated<SessionWithUserDto> (from common.ts).
export type SessionWithUserDto = SessionDto & {
  user: {
    id: string;
    name: string;
    email: string;
    role: Role;
    banned: boolean;
  };
};

// GET /api/sessions/me: what the dashboard needs for the logged-in user
export type MeDto = {
  user: {
    id: string;
    name: string;
    email: string;
    role: Role;
    image: string | null;
  };
  business: { id: number; name: string } | null; // BUSINESS users only
  session: {
    id: string;
    expiresAt: string;
    impersonatedBy: string | null;
  };
};

export type RevokeResultDto = {
  revoked: number;
};
