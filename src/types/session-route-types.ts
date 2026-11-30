import { z } from "zod";
import { authIdSchema, paginationSchema } from "@/types/common";

// What /api/sessions accepts. Response shapes are in session-types.ts.

// ---------- Reusable field rules ----------

// Query string boolean: only "true" or "false"
const queryBool = z.enum(["true", "false"]).transform((v) => v === "true");

const reason = z.string().trim().min(1).max(200);

// ---------- Schemas (validate with .parse) ----------

// GET /api/sessions?userId=...&activeOnly=true&limit=20&offset=0
// ADMIN can see any user; others only their own (checked in the service).
export const listSessionsSchema = paginationSchema
  .extend({
    userId: authIdSchema.optional(),
    activeOnly: queryBool.default(true), // hide expired sessions
  })
  .strict();

// Route params: /api/sessions/:id
export const sessionIdSchema = z.object({
  id: authIdSchema,
});

// DELETE /api/sessions/:id (reason is saved in audit_log only)
export const revokeSessionSchema = z
  .object({
    reason: reason.optional(),
  })
  .strict();

// POST /api/sessions/revoke: sign one user out everywhere
// (e.g. after banning them). keepCurrent = "everywhere else".
export const revokeUserSessionsSchema = z
  .object({
    userId: authIdSchema,
    keepCurrent: z.boolean().default(false),
    reason: reason.optional(),
  })
  .strict();

// ---------- Types ----------

export type ListSessionsInput = z.infer<typeof listSessionsSchema>;
export type SessionId = z.infer<typeof sessionIdSchema>;
export type RevokeSessionInput = z.infer<typeof revokeSessionSchema>;
export type RevokeUserSessionsInput = z.infer<typeof revokeUserSessionsSchema>;
