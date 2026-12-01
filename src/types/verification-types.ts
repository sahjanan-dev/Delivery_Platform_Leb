import { z } from "zod";
import { authIdSchema, notEmpty, notEmptyMessage } from "@/types/common";

// A Verification is a short-lived secret Better Auth keeps while a user proves something:
//   identifier -> what is being verified (an email, or a key like "reset-password:<token>")
//   value      -> the secret to check (a token or a one-time code)
//   expiresAt  -> after this the row is useless and can be deleted
// The value is NEVER returned by the API: anyone who has it can finish the verification.

// ---------- Reusable field rules ----------

const identifierSchema = z.string().trim().min(1, "identifier is required").max(255);

const valueSchema = z.string().min(1, "value is required").max(1024);

// Must be in the future when it is set
const expiresAtSchema = z.coerce//z.coerce converts the input to the target type before Zod validates it.
  .date()
  .refine((d) => d.getTime() > Date.now(), { message: "expiresAt must be in the future" });

// ---------- Schemas (validate with .parse) ----------

export const createVerificationSchema = z
  .object({
    identifier: identifierSchema,
    value: valueSchema,
    expiresAt: expiresAtSchema,
  })
  .strict();

// identifier never changes; a new code or a new expiry can be set.
export const updateVerificationSchema = z
  .object({
    value: valueSchema,
    expiresAt: expiresAtSchema,
  })
  .partial()
  .strict()
  .refine(notEmpty, notEmptyMessage);// custom check after validation: rejects {} with "Nothing to update"

// Checking a code the user typed or clicked: identifier + value must both match
// a row that has not expired (checked in the service).
export const checkVerificationSchema = z
  .object({
    identifier: identifierSchema,
    value: valueSchema,
  })
  .strict();

// Query string: ?identifier=...
export const verificationIdentifierSchema = z.object({
  identifier: identifierSchema,
});

// Route params: /api/verifications/:id
export const verificationIdSchema = z.object({
  id: authIdSchema,
});

// ---------- Types ----------

export type CreateVerificationInput = z.infer<typeof createVerificationSchema>;
export type UpdateVerificationInput = z.infer<typeof updateVerificationSchema>;
export type CheckVerificationInput = z.infer<typeof checkVerificationSchema>;
export type VerificationIdentifier = z.infer<typeof verificationIdentifierSchema>;
export type VerificationId = z.infer<typeof verificationIdSchema>;

// What the API returns for a verification: never the value
export type SafeVerification = {
  id: string;
  identifier: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
};
