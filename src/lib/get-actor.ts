import { auth, isBanned } from "@/lib/auth";
import { SessionRepository } from "@/repository/session-repository";
import { ForbiddenException } from "@/exceptions/forbidden-exception";
import { UnauthorizedException } from "@/exceptions/unauthorized-exception";
import type { UserActor } from "@/types/actor-types";

// Builds the Actor for a dashboard user from the login cookie of the request.
// Better Auth checks the cookie's signature and the session's end date; the session is then loaded
// with what the Actor needs about its user (role, ban, business).
// Takes anything with headers: a Request in the API, { headers: await headers() } in a page.
export async function getUserActor({ headers }: { headers: Headers }): Promise<UserActor> {
  const login = await auth.api.getSession({ headers });
  if (!login) throw new UnauthorizedException();

  const session = await SessionRepository.findByToken(login.session.token);
  if (!session) throw new UnauthorizedException("Your session has expired. Please sign in again.");

  const { user } = session;
  if (isBanned(user)) throw new ForbiddenException("This account is banned."); // banned after signing in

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
