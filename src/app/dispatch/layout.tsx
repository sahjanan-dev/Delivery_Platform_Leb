import { Suspense, type ReactNode } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getUserActor } from "@/lib/get-actor";
import { AppException } from "@/exceptions/app-exception";
import type { UserActor } from "@/types/actor-types";
import { SignOutButton } from "./sign-out-button";

// Everything under /dispatch is for our staff (ADMIN, DISPATCHER).
// This check only decides what is shown. The data is protected by the API, which checks every request itself.

export const metadata: Metadata = { title: "Dispatch", robots: { index: false, follow: false } };

// The signed-in user, or why they can't come in
async function readActor(): Promise<UserActor | AppException> {
  const requestHeaders = await headers();
  try {
    return await getUserActor({ headers: requestHeaders });
  } catch (err) {
    if (err instanceof AppException) return err;
    throw err;
  }
}

async function StaffOnly({ children }: { children: ReactNode }) {
  const actor = await readActor();
  if (actor instanceof AppException && actor.status === 401) redirect("/login");

  if (actor instanceof AppException || actor.role === "BUSINESS") {
    return (
      <main className="p-6">
        <p className="mb-4">{actor instanceof AppException ? actor.message : "This page is for our staff only."}</p>
        <SignOutButton />
      </main>
    );
  }
  return (
    <>
      <header className="flex items-center justify-between border-b border-zinc-200 bg-white px-4 py-3">
        <span className="font-bold">Dispatch</span>
        <div className="flex items-center gap-3 text-sm">
          <span>
            {actor.name} <span className="text-zinc-500">({actor.role.toLowerCase()})</span>
          </span>
          <SignOutButton />
        </div>
      </header>
      {children}
    </>
  );
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 bg-zinc-50 text-zinc-900 scheme-light">
      <Suspense fallback={<p className="p-6">Loading…</p>}>
        <StaffOnly>{children}</StaffOnly>
      </Suspense>
    </div>
  );
}
