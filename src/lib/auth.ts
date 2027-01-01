import "dotenv/config";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { prisma } from "@/lib/prisma";

// The login of dashboard users (ADMIN, DISPATCHER, BUSINESS), with Better Auth: email + password.
// It uses our own tables: User, accounts (the password hash), sessions and verifications.
// Its endpoints are under /api/auth, e.g. POST /api/auth/sign-in/email and POST /api/auth/sign-out.
//
// Needs in .env:
//   BETTER_AUTH_SECRET -> signs the login cookie: a long random string, different on each server.
//                         Changing it signs everyone out.
//   APP_URL            -> in production: logins are accepted only from this address

const isProduction = process.env.NODE_ENV === "production";

type BanFields = { banned?: boolean | null; banExpires?: Date | null };

// Banned with no end date, or the ban has not ended yet
export function isBanned(user: BanFields): boolean {
  return Boolean(user.banned) && (!user.banExpires || user.banExpires > new Date());
}

const appUrl = process.env.APP_URL;

export const auth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET,
  // In development the address is read from the request: localhost on any port, or APP_URL (a tunnel)
  baseURL: isProduction
    ? appUrl
    : {
        allowedHosts: ["localhost:*", "127.0.0.1:*", ...(appUrl ? [new URL(appUrl).host] : [])],
        fallback: appUrl || "http://localhost:3000", // for a call without a known host
      },
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true, // accounts are made by an admin, never by the visitor
    minPasswordLength: 8, // same as account-types.ts
    maxPasswordLength: 128,
  },
  user: {
    // input: false -> a user can't change it through /api/auth/update-user
    additionalFields: { role: { type: "string", required: true, input: false } },
  },
  databaseHooks: {
    session: {
      create: {
        // The password was right, but a banned user gets no session
        before: async ({ userId }) => {
          const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { banned: true, banExpires: true },
          });
          if (!user || isBanned(user)) throw new APIError("FORBIDDEN", { message: "This account is banned." });
        },
      },
    },
  },
});
