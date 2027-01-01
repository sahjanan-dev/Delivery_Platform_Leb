"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// The links at the top of /dispatch. Only admins see "Riders" and "Prices": the pages and the API check it again.
export function DispatchNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  const links = [
    { href: "/dispatch", label: "Orders" },
    ...(isAdmin
      ? [
          { href: "/dispatch/riders", label: "Riders" },
          { href: "/dispatch/prices", label: "Prices" },
        ]
      : []),
  ];
  return (
    <nav aria-label="Dispatch" className="flex gap-1 text-sm">
      {links.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href ? "page" : undefined}
          className="flex min-h-9 items-center rounded-lg px-3 font-medium hover:bg-zinc-100 aria-[current=page]:bg-emerald-50 aria-[current=page]:text-emerald-900"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
