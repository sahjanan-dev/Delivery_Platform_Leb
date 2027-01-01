import { Suspense } from "react";
import type { Metadata } from "next";
import { AppException } from "@/exceptions/app-exception";
import { readActor } from "../read-actor";
import { PriceBoard } from "./price-board";

// /dispatch/prices: the delivery fee between every two zones. For admins only.
// The layout checks who is signed in, and the API refuses the changes of anyone who is not an admin.

export const metadata: Metadata = { title: "Prices" };

async function AdminOnly() {
  const actor = await readActor();
  if (actor instanceof AppException) return null; // the layout says why
  if (actor.role !== "ADMIN") return <p className="p-6">Only admins can change the prices.</p>;
  return <PriceBoard />;
}

export default function Page() {
  return (
    <Suspense fallback={<p className="p-6">Loading…</p>}>
      <AdminOnly />
    </Suspense>
  );
}
