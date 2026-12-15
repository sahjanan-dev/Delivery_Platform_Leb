import type { Metadata } from "next";
import { LoginForm } from "./login-form";

// /login: for our staff. Clients have no account, they order through the link the bot sends.

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 text-zinc-900 scheme-light">
      <LoginForm />
    </main>
  );
}
