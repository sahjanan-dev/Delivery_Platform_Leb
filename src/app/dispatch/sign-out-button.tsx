"use client";

import { useState } from "react";

export function SignOutButton() {
  const [failed, setFailed] = useState(false);

  async function signOut() {
    const res = await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => null);
    // A full page load, so no order stays in the browser's memory after signing out
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    if (res?.ok) window.location.assign("/login");
    else setFailed(true);
  }

  return (
    <button
      type="button"
      onClick={signOut}
      className="min-h-9 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium"
    >
      {failed ? "Not signed out. Try again" : "Sign out"}
    </button>
  );
}
