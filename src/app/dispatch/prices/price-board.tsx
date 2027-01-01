"use client";

import { useState, type FormEvent } from "react";
import type { Paginated } from "@/types/common";
import type { ZoneSummary } from "@/types/zone-types";
import type { ZonePriceSummary } from "@/types/zonePrice-type";
import { callApi, useLive } from "../orders-api";

// The price table: a row is the pickup zone, a column the drop-off zone. Tap a price to change it.
// The two directions are two prices: A -> B can cost more than B -> A.

type Trip = { from: ZoneSummary; to: ZoneSummary };
type Notice = { tone: "good" | "bad"; text: string };

// "3.00" -> "$3", "3.50" stays "$3.50"
const dollars = (price: string) => `$${price.replace(/\.00$/, "")}`;
const sameTrip = (a: Trip, b: Trip) => a.from.code === b.from.code && a.to.code === b.to.code;

export function PriceBoard() {
  const [version, setVersion] = useState(0); // raised after each change: the table loads again
  const [chosen, setChosen] = useState<Trip | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  // 100 is the most the API gives at once: enough for ten zones
  const zones = useLive<Paginated<ZoneSummary>>("/api/zones?limit=100", version);
  const prices = useLive<Paginated<ZonePriceSummary>>("/api/zone-prices?limit=100", version);
  const error = zones.error ?? prices.error;
  const list = zones.data?.data ?? [];
  const priceOf = ({ from, to }: Trip) =>
    prices.data?.data.find((p) => p.fromZone === from.code && p.toZone === to.code)?.priceUsd ?? null;

  function choose(trip: Trip | null) {
    setNotice(null);
    setChosen(trip);
  }

  return (
    <main className="mx-auto grid w-full max-w-6xl gap-4 p-4 lg:grid-cols-[3fr_2fr]">
      {/* On a phone, one at a time: the table, or the chosen price */}
      <section aria-label="Price table" className={`min-w-0 ${chosen ? "hidden lg:block" : ""}`}>
        <h1 className="text-2xl font-bold">Prices</h1>
        <p className="mb-3 mt-1 text-sm text-zinc-600">
          The delivery fee of a package. Tap a price to change it. Orders already made keep their fee.
        </p>

        {error && (
          <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
            {error.message} {zones.data && prices.data && "The prices may be out of date."}
          </p>
        )}
        {(!zones.data || !prices.data) && !error && <p className="text-zinc-600">Loading…</p>}
        {zones.data && list.length === 0 && (
          <p className="rounded-xl border border-zinc-200 bg-white p-4 text-zinc-600">There are no zones yet.</p>
        )}

        {prices.data && list.length > 0 && (
          <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white p-3">
            <table className="w-full border-separate border-spacing-1 text-center">
              <caption className="pb-2 text-left text-sm text-zinc-600">Pickup on the left, drop-off on top</caption>
              <thead>
                <tr>
                  <td />
                  {list.map((to) => (
                    <th key={to.code} scope="col" className="min-w-11 px-1 py-2 align-bottom">
                      {to.code}
                      <span className="hidden text-xs font-normal text-zinc-600 sm:block">{to.name}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.map((from) => (
                  <tr key={from.code}>
                    <th scope="row" className="px-1 text-left">
                      {from.code}
                      <span className="hidden text-xs font-normal text-zinc-600 sm:block">{from.name}</span>
                    </th>
                    {list.map((to) => {
                      const trip = { from, to };
                      const price = priceOf(trip);
                      return (
                        <td key={to.code}>
                          <button
                            type="button"
                            aria-label={`${from.name} to ${to.name}: ${price ? dollars(price) : "no price"}`}
                            aria-pressed={chosen !== null && sameTrip(chosen, trip)}
                            onClick={() => choose(trip)}
                            className="min-h-11 w-full rounded-lg border border-zinc-200 font-medium hover:border-zinc-400 aria-pressed:border-emerald-700 aria-pressed:bg-emerald-50 aria-pressed:ring-1 aria-pressed:ring-emerald-700"
                          >
                            {price ? dollars(price) : "–"}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* On a phone the names don't fit in the table */}
        <ul className="mt-3 text-sm text-zinc-600 sm:hidden">
          {list.map((zone) => (
            <li key={zone.code}>
              <b>{zone.code}</b> {zone.name}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-zinc-600">
          Our staff set the fee themselves for Buy &amp; bring, for a place outside the zones, and for a trip without a
          price (–).
        </p>
      </section>

      <section aria-label="Chosen price" className={chosen ? undefined : "hidden lg:block"}>
        {chosen && prices.data ? (
          <PriceForm
            // The form starts again for another trip, and when the saved price changes
            key={`${chosen.from.code}>${chosen.to.code}:${priceOf(chosen)}`}
            trip={chosen}
            price={priceOf(chosen)}
            notice={notice}
            onNotice={setNotice}
            onClose={() => choose(null)}
            onChanged={() => setVersion((n) => n + 1)}
          />
        ) : (
          <p className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-zinc-600">
            Choose a price to change it.
          </p>
        )}
      </section>
    </main>
  );
}

type FormProps = {
  trip: Trip;
  price: string | null;
  notice: Notice | null;
  onNotice: (notice: Notice | null) => void;
  onClose: () => void;
  onChanged: () => void;
};

function PriceForm({ trip: { from, to }, price, notice, onNotice, onClose, onChanged }: FormProps) {
  const [text, setText] = useState(price ?? "");
  const [sending, setSending] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (price !== null && Number(text) === Number(price)) {
      return onNotice({ tone: "good", text: "Nothing to save: the price is the same." });
    }
    onNotice(null);
    setSending(true);
    const result =
      price === null
        ? await callApi("/api/zone-prices", { fromZone: from.code, toZone: to.code, priceUsd: text })
        : await callApi(
            `/api/zone-prices/${encodeURIComponent(from.code)}/${encodeURIComponent(to.code)}`,
            { priceUsd: text, seen: { priceUsd: price } },
            "PATCH",
          );
    setSending(false);
    onNotice(
      result.ok
        ? { tone: "good", text: "Saved. The next orders get this price." }
        : { tone: "bad", text: result.error.message },
    );
    // Another admin was faster: load their price. After any other refusal, what was typed stays.
    if (result.ok || ["PRICE_CHANGED", "UNIQUE_CONSTRAINT"].includes(result.error.code)) onChanged();
  }

  return (
    <form onSubmit={save} className="rounded-xl border border-zinc-200 bg-white p-4">
      <div className="mb-3 flex items-start gap-3">
        <h2 className="text-lg font-bold">
          {from.name} → {to.name}
        </h2>
        <button type="button" onClick={onClose} className="ml-auto min-h-10 px-2 text-sm font-medium underline">
          Close
        </button>
      </div>
      {notice && (
        <p
          role={notice.tone === "bad" ? "alert" : "status"}
          className={`mb-3 rounded-lg p-3 text-sm ${
            notice.tone === "bad" ? "bg-red-50 text-red-800" : "bg-emerald-50 text-emerald-900"
          }`}
        >
          {notice.text}
        </p>
      )}
      <label className="block text-sm font-medium">
        Price in dollars
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          required
          type="number"
          inputMode="decimal"
          min="0.01"
          max="999999.99"
          step="0.01"
          autoComplete="off"
          className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base"
        />
      </label>
      {from.code !== to.code && (
        <p className="mt-2 text-sm text-zinc-600">
          Only this direction. {to.name} → {from.name} has its own price.
        </p>
      )}
      <button
        type="submit"
        disabled={sending}
        className="mt-4 min-h-11 rounded-lg bg-emerald-700 px-4 font-bold text-white disabled:opacity-60"
      >
        {sending ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
