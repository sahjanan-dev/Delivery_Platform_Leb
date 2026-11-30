import { SessionRepository } from "@/repository/session-repository";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { UnauthorizedException } from "@/exceptions/unauthorized-exception";
import type { UserActor } from "@/types/actor-types";

// Builds the Actor for a dashboard user from the request's login token.
//
// TEMPORARY until Better Auth is installed: the token is read from the
// "Authorization: Bearer <token>" header and looked up in the sessions table.
// When Better Auth is set up, replace the lookup with auth.api.getSession()
// and keep the checks below.
export async function getUserActor(req: Request): Promise<UserActor> {
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new UnauthorizedException();

  const session = await SessionRepository.findByToken(token);
  if (!session || session.expiresAt <= new Date()) {
    throw new UnauthorizedException("Your session has expired. Please sign in again.");
  }

  const { user } = session;
  // Banned with no end date, or the ban has not ended yet
  if (user.banned && (!user.banExpires || user.banExpires > new Date())) {
    throw new ForbiddenException("This account is banned.");
  }

  const base = {
    type: "USER" as const,
    userId: user.id,
    name: user.name,
    sessionId: session.id,
    impersonatedBy: session.impersonatedBy,
  };

  if (user.role === "BUSINESS") {
    // A BUSINESS user without a business is never let through (BR-12)
    const businessId = user.businessMembers?.businessId;
    if (businessId === undefined) throw new ForbiddenException("This account is not linked to a business.");
    return { ...base, role: "BUSINESS", businessId };
  }

  return { ...base, role: user.role, businessId: null };
}
