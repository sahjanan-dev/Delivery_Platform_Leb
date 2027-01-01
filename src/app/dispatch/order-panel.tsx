"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import type { CancelReason } from "@/app/generated/prisma/enums";
import { StatusBadge } from "./status-badge";
import {
  callApi,
  CANCEL_REASONS,
  clientName,
  isFinished,
  placeName,
  serviceWords,
  timeWords,
  useLive,
  type Changed,
  type Order,
  type OrderWithHistory,
  type Rider,
  type RiderLink,
} from "./orders-api";
import type { Paginated } from "@/types/common";

// One order: its details, what our staff can do with it, and its history.

const INPUT = "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base";
const PRIMARY = "min-h-11 rounded-lg bg-emerald-700 px-4 font-bold text-white disabled:opacity-60";
const SECONDARY = "min-h-11 rounded-lg border border-zinc-300 bg-white px-4 font-medium disabled:opacity-60";

type Notice = { tone: "good" | "warning" | "bad"; text: string };
const TONES: Record<Notice["tone"], string> = {
  good: "bg-emerald-50 text-emerald-900",
  warning: "bg-amber-50 text-amber-900",
  bad: "bg-red-50 text-red-800",
};

type Props = { id: number; version: number; onClose: () => void; onOpen: (id: number) => void; onChanged: () => void };

export function OrderPanel({ id, version, onClose, onOpen, onChanged }: Props) {
  const { data: order, error } = useLive<OrderWithHistory>(`/api/orders/${id}`, version);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [sending, setSending] = useState(false);
  // The rider's link is in the answer only once, so it stays here until the next change.
  // Every later change (another rider, taken back, delivered) stops it, so it is hidden then.
  // It is kept with the rider it was made for, and the box shows that rider, never the order's current one:
  // the order on screen is reloaded later, and may still name the previous rider until then.
  const [riderLink, setRiderLink] = useState<RiderLink | null>(null);

  // Sends a change, says what happened, and loads everything again: also after a refusal, because it often
  // means that the client or a colleague changed the order first.
  // Every change carries the order as shown here (seen): the server refuses it (409) if it changed since,
  // so a board left open can't undo what a colleague did.
  async function change(path: ChangePath, body: object, done: string) {
    setNotice(null);
    setSending(true);
    const seen = order && { status: order.status, riderId: order.riderId, priceUsd: order.priceUsd };
    const result = await callApi<Changed>(`/api/orders/${id}/${path}`, { ...body, seen });
    setSending(false);
    if (result.ok) setRiderLink(result.data.riderLink ?? null);
    if (!result.ok) setNotice({ tone: "bad", text: result.error.message });
    else if (result.data.clientTold === false) {
      setNotice({ tone: "warning", text: `${done} But WhatsApp did not send our message: please call the client.` });
    } else {
      setNotice({ tone: "good", text: result.data.clientTold ? `${done} The client was told on WhatsApp.` : done });
    }
    onChanged();
  }

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4">
      <div className="mb-3 flex items-center gap-3">
        <h2 className="text-xl font-bold">Order #{id}</h2>
        {order && <StatusBadge order={order} />}
        <button type="button" onClick={onClose} className="ml-auto min-h-10 px-2 text-sm font-medium underline">
          Close
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error.message} {order && "These details may be out of date."}
        </p>
      )}
      {notice && (
        <p role="status" className={`mb-3 rounded-lg p-3 text-sm ${TONES[notice.tone]}`}>
          {notice.text}
        </p>
      )}
      {riderLink && <RiderLinkBox link={riderLink} orderId={id} />}
      {!order && !error && <p className="text-zinc-600">Loading…</p>}

      {order && (
        <>
          <Details order={order} />
          <Proof order={order} />
          {order.retryOfOrderId !== null && (
            <OtherTry words="This is another try of" id={order.retryOfOrderId} onOpen={onOpen} />
          )}
          {order.retriedAsOrderId !== null && (
            <OtherTry words="Tried again as" id={order.retriedAsOrderId} onOpen={onOpen} />
          )}
          {order.status === "failed" && order.retriedAsOrderId === null && order.client && (
            <RetryForm order={order} sending={sending} change={change} />
          )}
          {/* key: when the status, the price or the rider changes, the forms start again from the new values */}
          {!isFinished(order) && (
            <Actions
              key={`${order.status}:${order.priceUsd}:${order.riderId}`}
              order={order}
              sending={sending}
              change={change}
            />
          )}
          <History order={order} />
        </>
      )}
    </div>
  );
}

// ---------- Details ----------

function Details({ order }: { order: Order }) {
  return (
    <dl className="space-y-3 text-sm">
      <Row label="Client">
        <bdi>{clientName(order)}</bdi>
        {order.client && <Phone digits={order.client.waId} />}
      </Row>
      <Row label="Service">{serviceWords(order)}</Row>
      <Row label="Delivery fee">{order.priceUsd === null ? "Not set" : `$${order.priceUsd}`}</Row>
      <Row label={order.service === "errand" ? "Buy from" : "Pickup"}>
        <Place order={order} side="pickup" />
      </Row>
      <Row label="Drop-off">
        <Place order={order} side="dropoff" />
      </Row>
      {order.items && <Row label={order.service === "errand" ? "What to buy" : "Contents"}>{order.items}</Row>}
      {(order.recipientName || order.recipientPhone) && (
        <Row label="Recipient">
          <bdi>{order.recipientName}</bdi>
          {order.recipientPhone && <Phone digits={order.recipientPhone} />}
        </Row>
      )}
      {order.notes && <Row label="Notes">{order.notes}</Row>}
      <Cash order={order} />
      {order.rider && (
        <Row label="Rider">
          <bdi>{order.rider.name}</bdi>
          <Phone digits={order.rider.phone} />
        </Row>
      )}
      {order.failReason && <Row label="Why it failed">{order.failReason}</Row>}
      {order.cancelReason && (
        <Row label="Why cancelled">
          {CANCEL_REASONS[order.cancelReason]}
          {order.cancelNote && `: ${order.cancelNote}`}
        </Row>
      )}
    </dl>
  );
}

// Cash on delivery, one line per currency: what the rider had to collect and, once delivered, what they
// collected. When the two differ the line is marked, in words and not only in colour, so staff can't miss it
// (the rider had to take $20 and entered $15). An empty amount at delivery means nothing was collected.
// A Buy & bring order with no amount set has nothing to compare with (the price is known only at the shop), so it
// shows just what was collected. Any other order with no amount set had nothing to collect: cash there is marked.
const CURRENCIES = [
  { due: "codUsd", got: "collectedUsd", unit: 100, words: (cents: bigint) => `$${(Number(cents) / 100).toFixed(2)}` },
  { due: "codLbp", got: "collectedLbp", unit: 1, words: (lbp: bigint) => `${lbp.toLocaleString("en-US")} LBP` },
] as const;

// "20.50" -> 2050n cents for dollars, "900000" -> 900000n for pounds: whole numbers, so no float rounding
const toWhole = (amount: string | null, unit: number): bigint =>
  amount === null ? 0n : unit === 1 ? BigInt(amount) : BigInt(Math.round(Number(amount) * unit));

function Cash({ order }: { order: Order }) {
  const delivered = order.status === "delivered";
  const noAmountSet = order.service === "errand" && order.codUsd === null && order.codLbp === null;
  const lines = CURRENCIES.flatMap(({ due, got, unit, words }) => {
    if (order[due] === null && (!delivered || order[got] === null)) return [];
    const dueAmount = toWhole(order[due], unit);
    const gotAmount = toWhole(order[got], unit);
    // Only a delivered order has what was collected
    const gap = delivered && !noAmountSet ? gotAmount - dueAmount : 0n;
    return [{ key: due, due: words(dueAmount), got: delivered ? words(gotAmount) : null, gap, words }];
  });
  if (lines.length === 0) return null;

  return (
    <Row label="Cash">
      {lines.map((line) => (
        <span key={line.key} className={line.gap === 0n ? "block" : "-mx-1 block rounded bg-amber-100 px-1 text-amber-950"}>
          {!noAmountSet && (
            <>
              To collect <span className="font-medium">{line.due}</span>
            </>
          )}
          {line.got !== null && (
            <>
              {noAmountSet ? "Collected " : " · collected "}
              <span className="font-medium">{line.got}</span>
            </>
          )}
          {line.gap !== 0n && (
            <span className="font-bold">
              {" · "}
              {line.words(line.gap < 0n ? -line.gap : line.gap)} {line.gap < 0n ? "less" : "more"}
            </span>
          )}
        </span>
      ))}
    </Row>
  );
}

// How the order ended: the rider's photo with the time and the place, or why our staff finished it without one.
// Orders finished before photos were required have neither.
const FAR_METERS = 300; // further than this from the drop-off is marked, unless the GPS itself was that unsure
const CLOCK_GAP_MS = 5 * 60_000;

function Proof({ order }: { order: OrderWithHistory }) {
  const { proof } = order;
  if (order.status !== "delivered" && order.status !== "failed") return null;
  if (!proof) {
    return (
      <section className="mt-4 border-t border-zinc-200 pt-4 text-sm">
        <h3 className="mb-2 font-bold">Proof</h3>
        <p dir="auto" className="rounded-lg bg-amber-100 p-3 wrap-break-word whitespace-pre-line text-amber-950">
          <span className="font-bold">No photo.</span> {order.noProofReason ?? "No reason was written."}
        </p>
      </section>
    );
  }

  const accuracy = Math.round(proof.accuracyM ?? 0);
  const far = proof.distanceM !== null && proof.distanceM - accuracy > FAR_METERS;
  const { deviceTime } = proof;
  const clocksDiffer =
    deviceTime !== null && Math.abs(Date.parse(proof.takenAt) - Date.parse(deviceTime)) > CLOCK_GAP_MS;
  const photoUrl = `/api/orders/${order.id}/proof`;
  return (
    <section className="mt-4 border-t border-zinc-200 pt-4 text-sm">
      <h3 className="mb-2 font-bold">Proof</h3>
      {proof.hasPhoto ? (
        <a href={photoUrl} target="_blank" rel="noopener noreferrer">
          {/* A private photo behind the login: next/image would fetch it without the cookie */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={photoUrl}
            alt={`Photo the rider took for order ${order.id}`}
            className="mb-3 max-h-80 w-full rounded-lg bg-zinc-100 object-contain"
          />
        </a>
      ) : (
        <p className="mb-3 text-zinc-600">The photo was erased with the client&apos;s personal data.</p>
      )}
      <dl className="space-y-3">
        <Row label="Time">
          {timeWords(proof.takenAt)}
          {clocksDiffer && (
            <span className="-mx-1 block rounded bg-amber-100 px-1 text-amber-950">
              The phone&apos;s clock said {timeWords(deviceTime)}
            </span>
          )}
        </Row>
        <Row label="Place">
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${proof.lat},${proof.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-emerald-800 underline"
          >
            Map
          </a>
          {proof.accuracyM !== null && ` (within ${metersWords(accuracy)})`}
          {proof.distanceM !== null && (
            <span className={far ? "-mx-1 block rounded bg-amber-100 px-1 font-bold text-amber-950" : "block"}>
              {metersWords(proof.distanceM)} from the drop-off
            </span>
          )}
        </Row>
      </dl>
    </section>
  );
}

const metersWords = (meters: number) => (meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(1)} km`);

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-2">
      <dt className="text-zinc-600">{label}</dt>
      {/* dir auto: what clients write may be in Arabic */}
      <dd dir="auto" className="min-w-0 wrap-break-word whitespace-pre-line text-start">
        {children}
      </dd>
    </div>
  );
}

// Numbers are saved as digits with the country code first
function Phone({ digits }: { digits: string }) {
  const number = `+${digits.replace(/\D/g, "")}`;
  return (
    <a href={`tel:${number}`} dir="ltr" className="ml-2 text-emerald-800 underline">
      {number}
    </a>
  );
}

function Place({ order, side }: { order: Order; side: "pickup" | "dropoff" }) {
  const place = order[side];
  const lines = [
    [place.building, place.floor && `floor ${place.floor}`, place.apartment && `apt ${place.apartment}`]
      .filter(Boolean)
      .join(", "),
    place.landmark,
    place.details,
  ].filter(Boolean);
  return (
    <>
      <span className="font-medium">{placeName(order, side)}</span>
      {place.zone ? ` (zone ${place.zone})` : place.lat === null ? ": the client wrote the address" : " (outside our zones)"}
      {place.lat !== null && place.lng !== null && (
        <a
          href={`https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lng}`}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-2 text-emerald-800 underline"
        >
          Map
        </a>
      )}
      {lines.map((line, i) => (
        <span key={i} dir="auto" className="block">
          {line}
        </span>
      ))}
    </>
  );
}

// ---------- Rider link ----------

// Shown once, right after the order is given to a rider: our staff send it to the rider.
// The name, the WhatsApp button and the link all come from the same answer, so they always match.
function RiderLinkBox({ link: { url, rider }, orderId }: { link: RiderLink; orderId: number }) {
  const [copied, setCopied] = useState(false);
  const message = `Order #${orderId}: ${url}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false); // the browser refused (a page that is not https): the link can still be selected by hand
    }
  }

  return (
    <div role="status" className="mb-3 space-y-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-950">
      <p>
        Send this link to <bdi className="font-bold">{rider.name}</bdi>. It is shown only now: if it gets lost, give the
        order to {rider.name} again for a new one.
      </p>
      <input
        readOnly
        value={url}
        dir="ltr"
        aria-label="Rider's link"
        onFocus={(e) => e.target.select()}
        className={`${INPUT} mt-0 font-mono text-sm`}
      />
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={copy} className={SECONDARY}>
          {copied ? "Copied" : "Copy link"}
        </button>
        <a
          href={`https://wa.me/${rider.phone.replace(/\D/g, "")}?text=${encodeURIComponent(message)}`}
          target="_blank"
          rel="noopener noreferrer"
          className={`${SECONDARY} inline-flex items-center`}
        >
          Send on WhatsApp
        </a>
      </div>
    </div>
  );
}

// ---------- Actions ----------

type ChangePath = "price" | "status" | "take-back" | "retry";

type ActionsProps = {
  order: Order;
  sending: boolean;
  change: (path: ChangePath, body: object, done: string) => Promise<void>;
};

// Which form is open under the buttons (null = only the buttons)
type Mode = "assign" | "deliver" | "fail" | "cancel" | null;

// What staff can do, by status:
//   quote     -> set the price, confirm for the client
//   new       -> give to a rider
//   assigned  -> picked up, another rider (or a new link), take back from the rider
//   picked_up -> delivered, failed, another rider, take back from the rider
//   any open order -> cancel
function Actions({ order, sending, change }: ActionsProps) {
  const [price, setPrice] = useState(order.priceUsd ?? "");
  const [mode, setMode] = useState<Mode>(null);
  const withRider = order.status === "assigned" || order.status === "picked_up";
  const form = { sending, change, close: () => setMode(null) }; // what every form below gets

  function sendPrice(e: FormEvent) {
    e.preventDefault();
    void change("price", { priceUsd: price.trim().replace(",", ".") }, "Price saved.");
  }

  return (
    <div className="mt-4 space-y-4 border-t border-zinc-200 pt-4">
      {order.status === "quote" && (
        <form onSubmit={sendPrice} className="flex items-end gap-2">
          <label className="flex-1 text-sm font-medium">
            Delivery fee in dollars
            <input
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              required
              pattern="\s*\d{1,6}([.,]\d{1,2})?\s*"
              title="An amount in dollars, like 3 or 3.50"
              inputMode="decimal"
              placeholder="3.50"
              autoComplete="off"
              className={INPUT}
            />
          </label>
          <button type="submit" disabled={sending} className={PRIMARY}>
            {price.trim() === order.priceUsd ? "Send again" : "Send price"}
          </button>
        </form>
      )}

      {mode === null && (
        <div className="flex flex-wrap gap-2">
          {order.status === "quote" && order.priceUsd !== null && (
            <button
              type="button"
              disabled={sending}
              onClick={() => change("status", { status: "new" }, "Order confirmed.")}
              className={SECONDARY}
            >
              Client agreed to ${order.priceUsd}
            </button>
          )}
          {order.status === "new" && (
            <button type="button" disabled={sending} onClick={() => setMode("assign")} className={PRIMARY}>
              Give to a rider
            </button>
          )}
          {order.status === "assigned" && (
            <button
              type="button"
              disabled={sending}
              onClick={() => change("status", { status: "picked_up" }, "Marked as picked up.")}
              className={PRIMARY}
            >
              Rider picked it up
            </button>
          )}
          {order.status === "picked_up" && (
            <>
              <button type="button" disabled={sending} onClick={() => setMode("deliver")} className={PRIMARY}>
                Delivered
              </button>
              <button type="button" disabled={sending} onClick={() => setMode("fail")} className={SECONDARY}>
                Failed
              </button>
            </>
          )}
          {withRider && (
            <>
              <button type="button" disabled={sending} onClick={() => setMode("assign")} className={SECONDARY}>
                Other rider or new link
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => change("take-back", {}, "Taken back from the rider. Their link stopped.")}
                className={SECONDARY}
              >
                Take back from rider
              </button>
            </>
          )}
          <button
            type="button"
            disabled={sending}
            onClick={() => setMode("cancel")}
            className={`${SECONDARY} text-red-800`}
          >
            Cancel order
          </button>
        </div>
      )}

      {mode === "assign" && <AssignForm order={order} {...form} />}
      {mode === "deliver" && <DeliverForm order={order} {...form} />}
      {mode === "fail" && <FailForm {...form} />}
      {mode === "cancel" && <CancelForm {...form} />}
    </div>
  );
}

function OtherTry({ words, id, onOpen }: { words: string; id: number; onOpen: (id: number) => void }) {
  return (
    <p className="mt-4 border-t border-zinc-200 pt-4 text-sm">
      {words}{" "}
      <button type="button" onClick={() => onOpen(id)} className="min-h-10 font-medium text-emerald-800 underline">
        order #{id}
      </button>
    </p>
  );
}

// A failed order is tried again as a new order with the same details. The fee starts as the old one: our staff decide
// what the second trip costs.
function RetryForm({ order, sending, change }: ActionsProps) {
  const [price, setPrice] = useState(order.priceUsd ?? "");

  function retry(e: FormEvent) {
    e.preventDefault();
    void change("retry", { priceUsd: price.trim().replace(",", ".") }, "A new order was made, and it needs a rider.");
  }

  return (
    <form onSubmit={retry} className="mt-4 space-y-2 border-t border-zinc-200 pt-4">
      <h3 className="text-sm font-bold">Try this order again</h3>
      <div className="flex items-end gap-2">
        <label className="flex-1 text-sm font-medium">
          Delivery fee of the second trip, in dollars
          <input
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            required
            pattern="\s*\d{1,6}([.,]\d{1,2})?\s*"
            title="An amount in dollars, like 3 or 3.50. 0 when it is free"
            inputMode="decimal"
            autoComplete="off"
            className={INPUT}
          />
        </label>
        <button type="submit" disabled={sending} className={PRIMARY}>
          Try again
        </button>
      </div>
      <p className="text-sm text-zinc-600">Agree on it with the client first. They get the fee on WhatsApp.</p>
    </form>
  );
}

type FormProps = Omit<ActionsProps, "order"> & { close: () => void };

const FORM = "space-y-3 rounded-lg bg-zinc-50 p-3";

type FormButtonsProps = { sending: boolean; close: () => void; label: string; danger?: boolean };

function FormButtons({ sending, close, label, danger }: FormButtonsProps) {
  return (
    <div className="flex gap-2">
      <button
        type="submit"
        disabled={sending}
        className={danger ? "min-h-11 rounded-lg bg-red-700 px-4 font-bold text-white disabled:opacity-60" : PRIMARY}
      >
        {label}
      </button>
      <button type="button" disabled={sending} onClick={close} className={SECONDARY}>
        Back
      </button>
    </div>
  );
}

// The active riders, with how many orders each has now, so the dispatcher sees who is free.
// Choosing the same rider again makes a new link and stops the old one.
function AssignForm({ order, sending, change, close }: FormProps & { order: Order }) {
  const { data, error } = useLive<Paginated<Rider>>("/api/riders?active=true&limit=100", 0);
  const [riderId, setRiderId] = useState(order.rider ? String(order.rider.id) : "");
  const same = order.rider !== null && String(order.rider.id) === riderId;

  function assign(e: FormEvent) {
    e.preventDefault();
    const body = { status: "assigned", riderId: Number(riderId) };
    void change("status", body, same ? "New link made." : "Given to the rider.");
  }

  return (
    <form onSubmit={assign} className={FORM}>
      {error && <p className="text-sm text-red-800">{error.message}</p>}
      {data?.data.length === 0 && <p className="text-sm text-zinc-600">There is no active rider. An admin adds them.</p>}
      <label className="block text-sm font-medium">
        Rider
        <select
          value={riderId}
          onChange={(e) => setRiderId(e.target.value)}
          required
          disabled={!data}
          className={INPUT}
        >
          <option value="">{data ? "Choose a rider" : "Loading…"}</option>
          {data?.data.map((rider) => (
            <option key={rider.id} value={rider.id}>
              {rider.name} · {rider.openOrders === 0 ? "free" : `${rider.openOrders} open`}
            </option>
          ))}
        </select>
      </label>
      {same && <p className="text-sm text-zinc-600">Same rider: they get a new link and the old one stops.</p>}
      {order.status === "picked_up" && !same && riderId && (
        <p className="text-sm text-zinc-600">The new rider has to pick it up from the first rider.</p>
      )}
      <FormButtons sending={sending} close={close} label={same ? "Make a new link" : "Give to this rider"} />
    </form>
  );
}

// Our staff have no photo to send, so they must say why the rider did not finish the order on their own page
function NoProofReason({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="block text-sm font-medium">
      Why is there no photo from the rider?
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
        maxLength={500}
        rows={2}
        placeholder="The rider's phone died"
        className={INPUT}
      />
    </label>
  );
}

// The cash collected starts as the cash to collect: our staff change it only when the rider got something else
function DeliverForm({ order, sending, change, close }: FormProps & { order: Order }) {
  const [usd, setUsd] = useState(order.codUsd ?? "");
  const [lbp, setLbp] = useState(order.codLbp ?? "");
  const [noProof, setNoProof] = useState("");

  function deliver(e: FormEvent) {
    e.preventDefault();
    const collectedUsd = usd.trim().replace(",", ".");
    const collectedLbp = lbp.replace(/[\s,]/g, "");
    const body = {
      status: "delivered",
      noProofReason: noProof.trim(),
      ...(collectedUsd && { collectedUsd }),
      ...(collectedLbp && { collectedLbp }),
    };
    void change("status", body, "Marked as delivered.");
  }

  return (
    <form onSubmit={deliver} className={FORM}>
      <p className="text-sm text-zinc-600">Cash the rider collected. Leave empty when there was none.</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-sm font-medium">
          Dollars
          <input
            value={usd}
            onChange={(e) => setUsd(e.target.value)}
            pattern="\s*\d{1,8}([.,]\d{1,2})?\s*"
            title="An amount in dollars, like 20 or 20.50"
            inputMode="decimal"
            autoComplete="off"
            className={INPUT}
          />
        </label>
        <label className="text-sm font-medium">
          Lebanese pounds
          <input
            value={lbp}
            onChange={(e) => setLbp(e.target.value)}
            pattern="[\d\s,]{1,20}"
            title="A whole amount in pounds, like 900000"
            inputMode="numeric"
            autoComplete="off"
            className={INPUT}
          />
        </label>
      </div>
      <NoProofReason value={noProof} onChange={setNoProof} />
      <FormButtons sending={sending} close={close} label="Mark as delivered" />
    </form>
  );
}

function FailForm({ sending, change, close }: FormProps) {
  const [reason, setReason] = useState("");
  const [noProof, setNoProof] = useState("");

  function fail(e: FormEvent) {
    e.preventDefault();
    const body = { status: "failed", failReason: reason.trim(), noProofReason: noProof.trim() };
    void change("status", body, "Marked as failed.");
  }

  return (
    <form onSubmit={fail} className={FORM}>
      <label className="block text-sm font-medium">
        Why could it not be delivered?
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
          maxLength={500}
          rows={2}
          className={INPUT}
        />
      </label>
      <NoProofReason value={noProof} onChange={setNoProof} />
      <p className="text-sm text-zinc-600">This can&apos;t be undone. After that you can try the order again.</p>
      <FormButtons sending={sending} close={close} label="Mark as failed" danger />
    </form>
  );
}

function CancelForm({ sending, change, close }: FormProps) {
  const [reason, setReason] = useState<CancelReason | "">("");
  const [note, setNote] = useState("");

  function cancel(e: FormEvent) {
    e.preventDefault();
    const body = { status: "cancelled", cancelReason: reason, cancelNote: note.trim() || undefined };
    void change("status", body, "Order cancelled.");
  }

  return (
    <form onSubmit={cancel} className={FORM}>
      <label className="block text-sm font-medium">
        Why is it cancelled?
        <select
          value={reason}
          onChange={(e) => setReason(e.target.value as CancelReason | "")}
          required
          className={INPUT}
        >
          <option value="">Choose a reason</option>
          {Object.entries(CANCEL_REASONS).map(([key, words]) => (
            <option key={key} value={key}>
              {words}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm font-medium">
        Note {reason !== "other" && <span className="font-normal text-zinc-600">(optional)</span>}
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          required={reason === "other"}
          maxLength={500}
          rows={2}
          className={INPUT}
        />
      </label>
      <p className="text-sm text-zinc-600">The client gets a WhatsApp message. This can&apos;t be undone.</p>
      <FormButtons sending={sending} close={close} label="Cancel this order" danger />
    </form>
  );
}

// ---------- History ----------

const EVENTS: Record<string, string> = {
  created: "Created",
  priced: "Price set",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  updated: "Details changed",
  assigned: "Given to a rider",
  unassigned: "Taken back from the rider",
  picked_up: "Picked up",
  delivered: "Delivered",
  failed: "Failed",
};
const ACTORS = { USER: "our staff", CUSTOMER: "the client", RIDER: "the rider", SYSTEM: "the system" };
// Said after the name, so staff know if it was one of them or a rider
const ROLES = { USER: "staff", RIDER: "rider" } as const;

// "Sara (staff)", "Ali (rider)". Without a name (the client, the system, a deleted user): "our staff", "the client"
function Who({ event }: { event: OrderWithHistory["events"][number] }) {
  const role = event.actorType === "USER" || event.actorType === "RIDER" ? ROLES[event.actorType] : null;
  if (!event.actorName || !role) return <>{ACTORS[event.actorType]}</>;
  return (
    <>
      <bdi className="font-medium">{event.actorName}</bdi> ({role})
    </>
  );
}

function History({ order }: { order: OrderWithHistory }) {
  return (
    <section className="mt-4 border-t border-zinc-200 pt-4">
      <h3 className="mb-2 text-sm font-bold">History</h3>
      <ol className="space-y-1 text-sm">
        {order.events.map((event) => (
          <li key={event.id} className="flex justify-between gap-2">
            <span>
              {EVENTS[event.type] ?? event.type} by <Who event={event} />
            </span>
            <time dateTime={event.createdAt} className="shrink-0 text-zinc-600">
              {timeWords(event.createdAt)}
            </time>
          </li>
        ))}
      </ol>
    </section>
  );
}
