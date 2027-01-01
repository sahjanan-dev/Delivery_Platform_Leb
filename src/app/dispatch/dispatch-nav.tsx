"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLive } from "./orders-api";

// The links at the top of /dispatch. Only admins see "Riders" and "Prices": the pages and the API check it again.
export function DispatchNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  // How many clients wait for an answer, counted again every 15 seconds like the lists
  const { data } = useLive<{ data: { answered: boolean }[] }>("/api/conversations", 0);
  const waiting = data?.data.filter((client) => !client.answered).length ?? 0;
  const links = [
    { href: "/dispatch", label: "Orders" },
    { href: "/dispatch/messages", label: "Messages", count: waiting },
    ...(isAdmin
      ? [
          { href: "/dispatch/riders", label: "Riders" },
          { href: "/dispatch/prices", label: "Prices" },
        ]
      : []),
  ];
  return (
    <nav aria-label="Dispatch" className="flex gap-1 text-sm">
      {links.map(({ href, label, count = 0 }: { href: string; label: string; count?: number }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href ? "page" : undefined}
          className="flex min-h-9 items-center rounded-lg px-3 font-medium hover:bg-zinc-100 aria-[current=page]:bg-emerald-50 aria-[current=page]:text-emerald-900"
        >
          {label}
          {count > 0 && (
            <span className="ml-1.5 rounded-full bg-red-700 px-1.5 text-xs font-bold text-white tabular-nums">{count}</span>
          )}
        </Link>
      ))}
    </nav>
  );
}
