"use client";

import { useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import type { Paginated } from "@/types/common";
import { useLive, type Rider } from "../orders-api";
import { RiderPanel, type Notice } from "./rider-panel";

// The riders: the list on the left, the chosen rider or the "new rider" form on the right (on a phone, one at a time).
// Like the order board, what is open is in the URL, so a refresh or the Back button keeps it:
//   /dispatch/riders?show=stopped&search=ali&page=2&rider=4     (rider=new -> the form to add one)

const FILTERS = [
  { key: "active", label: "Active", query: "active=true", empty: "There is no active rider." },
  { key: "stopped", label: "Stopped", query: "active=false", empty: "No rider is stopped." },
  { key: "all", label: "All", query: "", empty: "There are no riders yet." },
] as const;
type Filter = (typeof FILTERS)[number];

export type Chosen = number | "new";

const PAGE_SIZE = 25;
const BUTTON = "min-h-10 rounded-lg border border-zinc-300 bg-white px-4 font-medium disabled:opacity-40";

// A number from the URL, or null when someone typed something else
function positive(text: string | null): number | null {
  return text && /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null;
}

export function RiderBoard() {
  const params = useSearchParams();
  const filter = FILTERS.find((f) => f.key === params.get("show")) ?? FILTERS[0];
  const search = (params.get("search") ?? "").trim().slice(0, 100); // the API takes 100 characters at most
  const page = positive(params.get("page")) ?? 1;
  const chosen: Chosen | null = params.get("rider") === "new" ? "new" : positive(params.get("rider"));

  const [version, setVersion] = useState(0); // raised after each change: everything loads again
  // What the last change did. Kept with its rider, so it is not shown on another one.
  const [notice, setNotice] = useState<(Notice & { on: Chosen }) | null>(null);

  const query = new URLSearchParams(filter.query);
  if (search) query.set("search", search);
  query.set("limit", String(PAGE_SIZE));
  query.set("offset", String((page - 1) * PAGE_SIZE));
  const list = useLive<Paginated<Rider>>(`/api/riders?${query}`, version);
  const pages = Math.max(1, Math.ceil((list.data?.pagination.total ?? 0) / PAGE_SIZE));

  // Changes the URL, and the screen follows. What is not sent stays as it is; rider: null closes the panel.
  // Another filter or search starts again from page 1.
  function go(to: { show?: Filter["key"]; search?: string; page?: number; rider?: Chosen | null }) {
    const next = new URLSearchParams({ show: to.show ?? filter.key });
    const nextSearch = to.search ?? search;
    if (nextSearch) next.set("search", nextSearch);
    const nextPage = to.page ?? (to.show !== undefined || to.search !== undefined ? 1 : page);
    if (nextPage > 1) next.set("page", String(nextPage));
    const rider = to.rider === undefined ? chosen : to.rider;
    if (rider) next.set("rider", String(rider));
    setNotice(null);
    window.history.pushState(null, "", `?${next}`);
  }

  function submitSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    go({ search: String(new FormData(e.currentTarget).get("search")).trim(), rider: null });
  }

  function added(id: number) {
    go({ show: "active", search: "", rider: id }); // so the new rider is in the list, whatever was shown before
    setNotice({ on: id, tone: "good", text: "Rider added. You can give them orders now." });
    setVersion((n) => n + 1);
  }

  return (
    <main className="mx-auto grid w-full max-w-6xl gap-4 p-4 lg:grid-cols-2">
      <section aria-label="Riders" className={chosen ? "hidden lg:block" : undefined}>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">Riders</h1>
          <button
            type="button"
            onClick={() => go({ rider: "new" })}
            className="min-h-10 rounded-lg bg-emerald-700 px-4 font-bold text-white"
          >
            Add a rider
          </button>
        </div>

        <div className="mb-3 flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={f.key === filter.key}
              onClick={() => go({ show: f.key, rider: null })}
              className="min-h-10 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium aria-pressed:border-emerald-700 aria-pressed:bg-emerald-700 aria-pressed:text-white"
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* key: the Back button changes the search in the URL, and the box follows */}
        <form key={search} role="search" onSubmit={submitSearch} className="mb-3 flex gap-2">
          <input
            name="search"
            defaultValue={search}
            maxLength={100}
            aria-label="Name or phone number"
            placeholder="Name or phone number"
            className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base"
          />
          <button type="submit" className={BUTTON}>
            Search
          </button>
          {search && (
            <button type="button" onClick={() => go({ search: "", rider: null })} className={BUTTON}>
              Clear
            </button>
          )}
        </form>

        {list.error && (
          <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
            {list.error.message} {list.data && "The list may be out of date."}
          </p>
        )}
        {!list.data && !list.error && <p className="text-zinc-600">Loading…</p>}
        {list.data?.data.length === 0 && (
          <p className="rounded-xl border border-zinc-200 bg-white p-4 text-zinc-600">
            {page > 1 ? "Nothing on this page." : search ? "No rider matches this search." : filter.empty}
          </p>
        )}
        <ul className="space-y-2">
          {list.data?.data.map((rider) => (
            <li key={rider.id}>
              <RiderCard rider={rider} chosen={rider.id === chosen} onChoose={() => go({ rider: rider.id })} />
            </li>
          ))}
        </ul>

        {list.data && (pages > 1 || page > 1) && (
          <div className="mt-3 flex items-center justify-between text-sm">
            <button type="button" disabled={page <= 1} onClick={() => go({ page: page - 1 })} className={BUTTON}>
              Previous
            </button>
            <span>
              Page {page} of {pages}
            </span>
            <button type="button" disabled={page >= pages} onClick={() => go({ page: page + 1 })} className={BUTTON}>
              Next
            </button>
          </div>
        )}
      </section>

      <section aria-label="Chosen rider" className={chosen ? undefined : "hidden lg:block"}>
        {chosen ? (
          <RiderPanel
            key={chosen}
            id={chosen}
            version={version}
            notice={notice?.on === chosen ? notice : null}
            onNotice={(next) => setNotice(next && { ...next, on: chosen })}
            onClose={() => go({ rider: null })}
            onAdded={added}
            onChanged={() => setVersion((n) => n + 1)}
          />
        ) : (
          <p className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-zinc-600">
            Choose a rider to change their details.
          </p>
        )}
      </section>
    </main>
  );
}

// <bdi> keeps an Arabic name from mixing up the order of the words on the line.
function RiderCard({ rider, chosen, onChoose }: { rider: Rider; chosen: boolean; onChoose: () => void }) {
  return (
    <button
      type="button"
      aria-current={chosen ? "true" : undefined}
      onClick={onChoose}
      className="block w-full rounded-xl border border-zinc-200 bg-white p-3 text-left hover:border-zinc-400 aria-current:border-emerald-700 aria-current:ring-1 aria-current:ring-emerald-700"
    >
      <span className="flex items-center justify-between gap-2">
        <bdi className="truncate font-bold">{rider.name}</bdi>
        <span
          className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
            rider.active ? "bg-emerald-100 text-emerald-900" : "bg-zinc-200 text-zinc-700"
          }`}
        >
          {rider.active ? "Active" : "Stopped"}
        </span>
      </span>
      <span className="mt-1 flex justify-between gap-2 text-sm text-zinc-600">
        <span>+{rider.phone}</span>
        <span>
          {rider.payPercent}% · {rider.openOrders === 0 ? "free" : `${rider.openOrders} open`}
        </span>
      </span>
    </button>
  );
}
