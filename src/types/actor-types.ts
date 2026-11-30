import { z } from "zod";
import { ActorType, type Role } from "@/app/generated/prisma/enums";

export { ActorType }; // so callers can import it from here too

// Who is making a request. Every route builds an Actor (from a session,
// a rider link or an order-form link) and passes it to the service.

// ---------- Schemas (validate with .parse) ----------

// USER | RIDER | CUSTOMER | SYSTEM (from schema.prisma)
export const actorTypeSchema = z.enum(ActorType);

// Roles that work inside /dispatch (staff, not businesses)
export const STAFF_ROLES = ["ADMIN", "DISPATCHER"] as const satisfies readonly Role[];

// ---------- Types ----------

export type StaffRole = (typeof STAFF_ROLES)[number];

// Shared by every logged-in dashboard user
type UserActorBase = {
  type: "USER";
  userId: string;
  name: string;
  sessionId: string; // lets a user sign out "everywhere but here"
  impersonatedBy: string | null; // admin id when an admin is impersonating
};

export type StaffActor = UserActorBase & {
  role: StaffRole;
  businessId: null;
};

// A BUSINESS user always has a business (BusinessMember.userId is the PK).
// A BUSINESS user with no business must be rejected, never given a null one.
export type BusinessActor = UserActorBase & {
  role: "BUSINESS";
  businessId: number;
};

export type UserActor = StaffActor | BusinessActor;

// Rider using /r/[token]: a valid, not revoked, not expired OrderAssignment.
// Can only touch that one order.
export type RiderActor = {
  type: "RIDER";
  riderId: number;
  assignmentId: number;
  orderId: number;
};

// Customer using /o/[token]: an OrderForm that is not expired and not submitted yet.
export type CustomerActor = {
  type: "CUSTOMER";
  clientId: number;
  orderFormId: number;
};

// Background job, webhook or scheduled task
export type SystemActor = {
  type: "SYSTEM";
  source: string; // e.g. "wa-webhook", "pg-boss:notify", "cron:expire-forms"
};

export type Actor = UserActor | RiderActor | CustomerActor | SystemActor;
