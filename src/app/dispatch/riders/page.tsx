import { Suspense } from "react";
import type { Metadata } from "next";
import { AppException } from "@/exceptions/app-exception";
import { readActor } from "../read-actor";
import { RiderBoard } from "./rider-board";

// /dispatch/riders: add, change and stop riders. For admins only, because the pay share is set here.
// The layout checks who is signed in, and the API refuses the changes of anyone who is not an admin.

export const metadata: Metadata = { title: "Riders" };

async function AdminOnly() {
  const actor = await readActor();
  if (actor instanceof AppException) return null; // the layout says why
  if (actor.role !== "ADMIN") return <p className="p-6">Only admins can add or change riders.</p>;
  return <RiderBoard />;
}

export default function Page() {
  return (
    <Suspense fallback={<p className="p-6">Loading…</p>}>
      <AdminOnly />
    </Suspense>
  );
}
