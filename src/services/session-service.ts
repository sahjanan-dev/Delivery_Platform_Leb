 import { SessionRepository, type SessionRow } from "@/repository/session-repository";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import type { Paginated } from "@/types/common";
import type { Actor, UserActor } from "@/types/actor-types";
import {
  listSessionsSchema,
  revokeSessionSchema,
  revokeUserSessionsSchema,
  sessionIdSchema,
} from "@/types/session-route-types";
import type { MeDto, RevokeResultDto, SessionWithUserDto } from "@/types/session-types";

// Who may do what:
//   ADMIN       -> any user's sessions
//   DISPATCHER  -> own sessions only
//   BUSINESS    -> own sessions only
//   RIDER / CUSTOMER / SYSTEM -> nothing here (they have no dashboard sessions)

// Only logged-in dashboard users can use /api/sessions
function requireUser(actor: Actor): UserActor {
  if (actor.type !== "USER") throw new ForbiddenException("Only dashboard users can manage sessions.");
  return actor;
}

const isAdmin = (actor: UserActor) => actor.role === "ADMIN";

// Non-admins can only touch their own sessions
function assertCanAccess(actor: UserActor, ownerId: string): void {
  if (!isAdmin(actor) && ownerId !== actor.userId) {
    throw new ForbiddenException("You can only manage your own sessions.");
  }
}

// Database row -> what the API returns (dates as ISO strings)
function toDto(s: SessionRow, actor: UserActor): SessionWithUserDto {
  return {
    id: s.id,
    userId: s.userId,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
    ipAddress: s.ipAddress,
    userAgent: s.userAgent,
    impersonatedBy: s.impersonatedBy,
    isCurrent: s.id === actor.sessionId,
    isExpired: s.expiresAt <= new Date(),
    user: { ...s.user, banned: s.user.banned ?? false },
  };
}

const notFound = (id: string) =>
  new NotFoundException(`No session found with the id "${id}". It may have expired or been signed out.`);

// Every method takes the Actor (built by the route) plus raw input (unknown),
// and validates the input with Zod .parse(). A ZodError becomes a 400 in handleError().
export class SessionService {
  // GET /api/sessions?userId=...&activeOnly=true&limit=20&offset=0
  static async list(actor: Actor, query: unknown): Promise<Paginated<SessionWithUserDto>> {
    const user = requireUser(actor);
    const { limit, offset, activeOnly, ...input } = listSessionsSchema.parse(query);

    // A non-admin asking for someone else's sessions (?userId=other) gets a 403 here.
    if (input.userId) assertCanAccess(user, input.userId);

    // Whose sessions to list:
    //   ADMIN      -> input.userId: the ?userId= from the URL, or undefined = everyone's sessions
    //   non-admin  -> user.userId: always their own, even when ?userId= is left out
    const userId = isAdmin(user) ? input.userId : user.userId;

    const filter = { userId, activeOnly };
    const [rows, total] = await Promise.all([
      SessionRepository.findMany(filter, limit, offset),
      SessionRepository.count(filter),
    ]);
    return { data: rows.map((s) => toDto(s, user)), pagination: { limit, offset, total } };
  }

  // GET /api/sessions/:id
  static async getById(actor: Actor, params: unknown): Promise<SessionWithUserDto> {
    const user = requireUser(actor);
    const { id } = sessionIdSchema.parse(params);

    const session = await SessionRepository.findById(id);
    // Same 404 for "missing" and "not yours", so ids of other users' sessions can't be guessed
    if (!session || (!isAdmin(user) && session.userId !== user.userId)) throw notFound(id);
    return toDto(session, user);
  }

  // DELETE /api/sessions/:id
  static async revoke(actor: Actor, params: unknown, body: unknown): Promise<RevokeResultDto> {
    const user = requireUser(actor);
    const { id } = sessionIdSchema.parse(params);
    const { reason } = revokeSessionSchema.parse(body ?? {});

    const session = await SessionRepository.findById(id);
    if (!session || (!isAdmin(user) && session.userId !== user.userId)) throw notFound(id);

    const revoked = await SessionRepository.deleteById(session, {
      actorUserId: user.userId,
      actorName: user.name,
      reason,
    });
    return { revoked };
  }

  // POST /api/sessions/revoke  { userId, keepCurrent?, reason? }
  static async revokeAllForUser(actor: Actor, body: unknown): Promise<RevokeResultDto> {
    const user = requireUser(actor);
    const { userId, keepCurrent, reason } = revokeUserSessionsSchema.parse(body);

    assertCanAccess(user, userId);
    if (!(await SessionRepository.userExists(userId))) {
      throw new NotFoundException(`No user found with the id "${userId}". Please check the id and try again.`);
    }

    // keepCurrent only makes sense for your own sessions ("sign out everywhere else")
    const keepSessionId = keepCurrent && userId === user.userId ? user.sessionId : null;

    const revoked = await SessionRepository.deleteByUser(userId, keepSessionId, {
      actorUserId: user.userId,
      actorName: user.name,
      reason,
    });
    return { revoked };
  }

  // GET /api/sessions/me
  static async me(actor: Actor): Promise<MeDto> {
    const user = requireUser(actor);

    const me = await SessionRepository.findMe(user.userId, user.sessionId);
    const session = me?.sessions[0];
    if (!me || !session) throw new NotFoundException("Your session was not found. Please sign in again.");

    return {
      user: { id: me.id, name: me.name, email: me.email, role: me.role, image: me.image },
      business: me.businessMembers?.business ?? null,
      session: {
        id: session.id,
        expiresAt: session.expiresAt.toISOString(),
        impersonatedBy: session.impersonatedBy,
      },
    };
  }
}
