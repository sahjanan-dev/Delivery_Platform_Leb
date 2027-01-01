"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import type { Paginated } from "@/types/common";
import { OrderPanel } from "./order-panel";
import { StatusBadge } from "./status-badge";
import {
  clientName,
  placeName,
  serviceWords,
  timeWords,
  useLive,
  type Order,
} from "./orders-api";

// The order board: the list on the left, the chosen order on the right (on a phone, one at a time).
// The tab, the page and the chosen order are in the URL, so a refresh or the Back button keeps them:
//   /dispatch?tab=new&page=2&order=152

// Each tab has:
//   key   -> its name in the URL (?tab=new)
//   label -> the words on the button
//   query -> the filter sent to the API (needsPrice=true: only the orders that have no price yet)
//   empty -> the sentence shown when there are no orders
// To add a tab, add a line here.
const TABS = [
  { key: "price", label: "Needs a price", query: "needsPrice=true", empty: "No order is waiting for a price." },
  {
    key: "client",
    label: "Waiting for client",
    query: "status=quote&needsPrice=false",
    empty: "No client has a price to confirm.",
  },
  { key: "new", label: "Needs a rider", query: "status=new", empty: "No order is waiting for a rider." },
  { key: "assigned", label: "Assigned", query: "status=assigned", empty: "No rider is on the way to a pickup." },
  { key: "picked_up", label: "Picked up", query: "status=picked_up", empty: "No rider is carrying an order." },
  { key: "failed", label: "Failed", query: "status=failed", empty: "No order failed." },
  { key: "all", label: "All", query: "", empty: "There are no orders yet." },
] as const;
type Tab = (typeof TABS)[number];

const PAGE_SIZE = 25;

// Checks that a number in the URL is valid. If someone types page=abc, it returns null and we go back to page 1.
function positive(text: string | null): number | null {
  return text && /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null;
}

export function OrderBoard() {
  // The URL is the "memory": it tells us which tab, which page and which order are open.
  const params = useSearchParams();
  const tab = TABS.find((t) => t.key === params.get("tab")) ?? TABS[0];
  const page = positive(params.get("page")) ?? 1;
  const chosen = positive(params.get("order"));

  const [version, setVersion] = useState(0); // raised after each change: everything loads again

  // useLive loads the orders from the API, and again every 15 seconds while the browser tab is visible.
  // It returns data (the orders) and error (when something went wrong).
  // Page 2: limit=25&offset=25 -> skip the first 25 and bring the next 25.
  const list = useLive<Paginated<Order>>(
    `/api/orders?${tab.query}&limit=${PAGE_SIZE}&offset=${(page - 1) * PAGE_SIZE}`,
    version,
  );
  const total = list.data?.pagination.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Changes the URL, and the screen follows:
  //   go({ tab: "new", order: null }) -> change the tab and close the order (back to page 1)
  //   go({ page: 2 })                 -> change only the page
  //   go({ order: 152 })              -> open order 152
  // What is not sent stays as it is. order: undefined = keep the open order, order: null = close it.
  // pushState changes the URL without reloading the page.
  function go(to: { tab?: Tab["key"]; page?: number; order?: number | null }) {
    const next = new URLSearchParams({ tab: to.tab ?? tab.key });
    const nextPage = to.page ?? (to.tab ? 1 : page);
    if (nextPage > 1) next.set("page", String(nextPage));
    const order = to.order === undefined ? chosen : to.order;
    if (order) next.set("order", String(order));
    window.history.pushState(null, "", `?${next}`);
  }

  return (
    <main className="mx-auto grid w-full max-w-6xl gap-4 p-4 lg:grid-cols-2">
      {/* Left: the tabs, then an error, "Loading…" or "no orders", then the cards, and Newer / Older at the end.
          hidden lg:block -> when an order is open, the list is hidden on a phone and stays on a large screen. */}
      <section aria-label="Orders" className={chosen ? "hidden lg:block" : undefined}>
        <h1 className="mb-3 text-2xl font-bold">Orders</h1>
        <div className="mb-3 flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={t.key === tab.key}
              onClick={() => go({ tab: t.key, order: null })}
              className="min-h-10 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium aria-pressed:border-emerald-700 aria-pressed:bg-emerald-700 aria-pressed:text-white"
            >
              {t.label}
              {/* Failed orders stay there, so their number only grows and means no work */}
              {t.key !== "all" && t.key !== "failed" && <Count query={t.query} version={version} />}
            </button>
          ))}
        </div>

        {list.error && (
          <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
            {list.error.message} {list.data && "The list may be out of date."}
          </p>
        )}
        {!list.data && !list.error && <p className="text-zinc-600">Loading…</p>}
        {list.data?.data.length === 0 && (
          <p className="rounded-xl border border-zinc-200 bg-white p-4 text-zinc-600">
            {page > 1 ? "Nothing on this page." : tab.empty}
          </p>
        )}
        <ul className="space-y-2">
          {list.data?.data.map((order) => (
            <li key={order.id}>
              <OrderCard order={order} chosen={order.id === chosen} onChoose={() => go({ order: order.id })} />
            </li>
          ))}
        </ul>

        {list.data && (pages > 1 || page > 1) && (
          <div className="mt-3 flex items-center justify-between text-sm">
            <button type="button" disabled={page <= 1} onClick={() => go({ page: page - 1 })} className={PAGE_BUTTON}>
              Newer
            </button>
            <span>
              Page {page} of {pages}
            </span>
            <button
              type="button"
              disabled={page >= pages}
              onClick={() => go({ page: page + 1 })}
              className={PAGE_BUTTON}
            >
              Older
            </button>
          </div>
        )}
      </section>

      {/* Right: the chosen order.
          key={chosen} -> another order starts a new panel, so a price typed for one order never stays on the next.
          onChanged    -> adds 1 to version, so the list, the counts and the details load again at once. */}
      <section aria-label="Chosen order" className={chosen ? undefined : "hidden lg:block"}>
        {chosen ? (
          <OrderPanel
            key={chosen}
            id={chosen}
            version={version}
            onClose={() => go({ order: null })}
            onOpen={(order) => go({ order })}
            onChanged={() => setVersion((n) => n + 1)}
          />
        ) : (
          <p className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-zinc-600">
            Choose an order to see its details.
          </p>
        )}
      </section>
    </main>
  );
}

const PAGE_BUTTON = "min-h-10 rounded-lg border border-zinc-300 bg-white px-4 font-medium disabled:opacity-40";

// How many orders a tab has. Only the total is needed, so it asks for one order.
// It is the number next to the tab's name.
function Count({ query, version }: { query: string; version: number }) {
  const { data } = useLive<Paginated<Order>>(`/api/orders?${query}&limit=1`, version);
  return data ? <span className="ml-1.5 tabular-nums opacity-80">{data.pagination.total}</span> : null;
}

// The card of one order: number, client, status, from where to where, service, time and price.
// <bdi> keeps an Arabic name from mixing up the order of the words on the line.
function OrderCard({ order, chosen, onChoose }: { order: Order; chosen: boolean; onChoose: () => void }) {
  return (
    <button
      type="button"
      aria-current={chosen ? "true" : undefined}
      onClick={onChoose}
      className="block w-full rounded-xl border border-zinc-200 bg-white p-3 text-left hover:border-zinc-400 aria-current:border-emerald-700 aria-current:ring-1 aria-current:ring-emerald-700"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="truncate font-bold">
          #{order.id} · <bdi>{clientName(order)}</bdi>
        </span>
        <StatusBadge order={order} />
      </span>
      <span className="mt-1 block text-sm">
        {placeName(order, "pickup")} → {placeName(order, "dropoff")}
      </span>
      <span className="mt-1 flex justify-between gap-2 text-sm text-zinc-600">
        <span>
          {serviceWords(order)} · {timeWords(order.createdAt)}
          {order.rider && (
            <>
              {" "}
              · <bdi>{order.rider.name}</bdi>
            </>
          )}
        </span>
        <span className="font-medium text-zinc-900">{order.priceUsd === null ? "No price" : `$${order.priceUsd}`}</span>
      </span>
    </button>
  );
}
