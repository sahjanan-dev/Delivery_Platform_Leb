import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
import { DatabaseException } from "@/exceptions/database-exception";
import { isDatabaseDown } from "@/exceptions/prisma-exception";

// Fields returned for a session. Session.token is NEVER selected: it is the login itself.
const safeSessionSelect = {
  id: true,
  userId: true,
  createdAt: true,
  updatedAt: true,
  expiresAt: true,
  ipAddress: true,
  userAgent: true,
  impersonatedBy: true,
  user: { select: { id: true, name: true, email: true, role: true, banned: true } },
} satisfies Prisma.SessionSelect;

export type SessionRow = Prisma.SessionGetPayload<{ select: typeof safeSessionSelect }>;

// Filters for the list: whose sessions, and whether to hide expired ones.
export type SessionFilter = { userId?: string; activeOnly: boolean };

// Who did it and why — saved in audit_log with every revoke.
export type AuditInfo = { actorUserId: string; actorName: string; reason?: string };

function toWhere({ userId, activeOnly }: SessionFilter): Prisma.SessionWhereInput {
  return {
    ...(userId && { userId }),
    ...(activeOnly && { expiresAt: { gt: new Date() } }),
  };
}

// Errors that can happen in any query: database down, or something unexpected.
function databaseError(err: unknown, action: string): DatabaseException {
  console.error(`[SessionRepository] ${action} failed:`, err); // full details stay in the server log
  if (isDatabaseDown(err)) {
    return new DatabaseException("We can't reach the database right now. Please try again in a few minutes.");
  }
  return new DatabaseException(`Something went wrong while trying to ${action}. Please try again.`);
}

// Session as stored in audit_log (dates as ISO strings, no user details)
function auditSnapshot(s: SessionRow) {
  return {
    id: s.id,
    userId: s.userId,
    expiresAt: s.expiresAt.toISOString(),
    ipAddress: s.ipAddress,
    userAgent: s.userAgent,
    impersonatedBy: s.impersonatedBy,
  };
}

export class SessionRepository {
  // One page of sessions, newest first
  static async findMany(filter: SessionFilter, limit: number, offset: number): Promise<SessionRow[]> {
    try {
      return await prisma.session.findMany({
        where: toWhere(filter),
        select: safeSessionSelect,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }], // fixed order so pages never overlap
        take: limit,
        skip: offset,
      });
    } catch (err) {
      throw databaseError(err, "load the list of sessions");
    }
  }

  static async count(filter: SessionFilter): Promise<number> {
    try {
      return await prisma.session.count({ where: toWhere(filter) });
    } catch (err) {
      throw databaseError(err, "count the sessions");
    }
  }

  static async findById(id: string): Promise<SessionRow | null> {
    try {
      return await prisma.session.findUnique({ where: { id }, select: safeSessionSelect });
    } catch (err) {
      throw databaseError(err, "load this session");
    }
  }

  // Delete one session and write the audit_log row in the same transaction.
  // Returns 0 if the session was already gone.
  static async deleteById(session: SessionRow, audit: AuditInfo): Promise<number> {
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.session.deleteMany({ where: { id: session.id } });
        if (count > 0) {
          await tx.auditLog.create({
            data: {
              actorUserId: audit.actorUserId,
              actorName: audit.actorName,
              action: "session.revoke",
              resourceType: "session",
              resourceId: session.id,
              before: auditSnapshot(session),
              after: audit.reason ? { reason: audit.reason } : undefined,
            },
          });
        }
        return count;
      });
    } catch (err) {
      throw databaseError(err, "sign out this session");
    }
  }

  // Delete every session of one user (optionally keeping one) + one audit_log row.
  static async deleteByUser(userId: string, keepSessionId: string | null, audit: AuditInfo): Promise<number> {
    try {
      return await prisma.$transaction(async (tx) => {
        const { count } = await tx.session.deleteMany({
          where: { userId, ...(keepSessionId && { id: { not: keepSessionId } }) },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: audit.actorUserId,
            actorName: audit.actorName,
            action: "session.revoke_all",
            resourceType: "user",
            resourceId: userId,
            after: { revoked: count, keptSessionId: keepSessionId, reason: audit.reason ?? null },
          },
        });
        return count;
      });
    } catch (err) {
      throw databaseError(err, "sign out this user's sessions");
    }
  }

  // Login check: the session behind a token, with what the Actor needs about its user
  static async findByToken(token: string) {
    try {
      return await prisma.session.findUnique({
        where: { token },
        select: {
          id: true,
          expiresAt: true,
          impersonatedBy: true,
          user: {
            select: {
              id: true,
              name: true,
              role: true,
              banned: true,
              banExpires: true,
              businessMembers: { select: { businessId: true } },
            },
          },
        },
      });
    } catch (err) {
      throw databaseError(err, "check your login");
    }
  }

  static async userExists(userId: string): Promise<boolean> {
    try {
      return (await prisma.user.count({ where: { id: userId } })) > 0;
    } catch (err) {
      throw databaseError(err, "check this user");
    }
  }

  // Everything GET /api/sessions/me needs, in one query
  static async findMe(userId: string, sessionId: string) {
    try {
      return await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          image: true,
          businessMembers: { select: { business: { select: { id: true, name: true } } } },
          sessions: { where: { id: sessionId }, select: { id: true, expiresAt: true, impersonatedBy: true } },
        },
      });
    } catch (err) {
      throw databaseError(err, "load your account");
    }
  }
}
