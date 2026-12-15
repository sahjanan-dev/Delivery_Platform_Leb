// Next.js needs this file to create the URLs under /api/auth (sign in, sign out, change password...).
// Better Auth answers them; our settings are in src/lib/auth.ts
import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth";

export const { GET, POST } = toNextJsHandler(auth);
