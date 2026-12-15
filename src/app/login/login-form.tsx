"use client";

import { useState, type FormEvent } from "react";

const INPUT = "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-base";

export function LoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function signIn(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setError(null);
    setSending(true);
    try {
      const res = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
      });
      // A full page load, so nothing from before the login is kept
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      if (res.ok) return window.location.assign("/dispatch");
      const data = await res.json().catch(() => null);
      setError(
        res.status === 429
          ? "Too many tries. Wait a moment and try again."
          : (data?.message ?? "Something went wrong. Please try again."),
      );
    } catch {
      setError("We can't reach the server. Check your connection and try again.");
    }
    setSending(false);
  }

  return (
    // method post: if the page's script has not loaded yet, the password never ends up in the URL
    <form method="post" onSubmit={signIn} className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-6">
      <h1 className="mb-5 text-2xl font-bold">Sign in</h1>
      <label className="mb-4 block text-sm font-medium">
        Email
        <input name="email" type="email" required autoComplete="username" className={INPUT} />
      </label>
      <label className="mb-4 block text-sm font-medium">
        Password
        <input name="password" type="password" required autoComplete="current-password" className={INPUT} />
      </label>
      {error && (
        <p role="alert" className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={sending}
        className="min-h-12 w-full rounded-lg bg-emerald-700 px-5 font-bold text-white disabled:opacity-60"
      >
        {sending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
