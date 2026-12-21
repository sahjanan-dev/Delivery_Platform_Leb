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
} from "./orders-api";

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

type Props = { id: number; version: number; onClose: () => void; onChanged: () => void };

export function OrderPanel({ id, version, onClose, onChanged }: Props) {
  const { data: order, error } = useLive<OrderWithHistory>(`/api/orders/${id}`, version);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [sending, setSending] = useState(false);

  // Sends a change, says what happened, and loads everything again: also after a refusal, because it often
  // means that the client or a colleague changed the order first.
  async function change(path: "price" | "status", body: object, done: string) {
    setNotice(null);
    setSending(true);
    const result = await callApi<Changed>(`/api/orders/${id}/${path}`, body);
    setSending(false);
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
      {!order && !error && <p className="text-zinc-600">Loading…</p>}

      {order && (
        <>
          <Details order={order} />
          {/* key: when the price or the status changes, the forms start again from the new values */}
          {!isFinished(order) && (
            <Actions key={`${order.status}:${order.priceUsd}`} order={order} sending={sending} change={change} />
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
      {order.codUsd && <Row label="Cash to collect">${order.codUsd}</Row>}
      {order.codLbp && <Row label="Cash to collect">{Number(order.codLbp).toLocaleString("en-US")} LBP</Row>}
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
      {place.zone ? ` (zone ${place.zone})` : " (outside our zones)"}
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

// ---------- Actions ----------

type ActionsProps = {
  order: Order;
  sending: boolean;
  change: (path: "price" | "status", body: object, done: string) => Promise<void>;
};

function Actions({ order, sending, change }: ActionsProps) {
  const [price, setPrice] = useState(order.priceUsd ?? "");
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState<CancelReason | "">("");
  const [note, setNote] = useState("");

  function sendPrice(e: FormEvent) {
    e.preventDefault();
    void change("price", { priceUsd: price.trim().replace(",", ".") }, "Price saved.");
  }

  function cancel(e: FormEvent) {
    e.preventDefault();
    const body = { status: "cancelled", cancelReason: reason, cancelNote: note.trim() || undefined };
    void change("status", body, "Order cancelled.");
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

      {!cancelling && (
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
          <button
            type="button"
            disabled={sending}
            onClick={() => setCancelling(true)}
            className={`${SECONDARY} text-red-800`}
          >
            Cancel order
          </button>
        </div>
      )}

      {cancelling && (
        <form onSubmit={cancel} className="space-y-3 rounded-lg bg-zinc-50 p-3">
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
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={sending}
              className="min-h-11 rounded-lg bg-red-700 px-4 font-bold text-white disabled:opacity-60"
            >
              Cancel this order
            </button>
            <button type="button" disabled={sending} onClick={() => setCancelling(false)} className={SECONDARY}>
              Keep it
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---------- History ----------

const EVENTS: Record<string, string> = {
  created: "Created",
  priced: "Price set",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  updated: "Details changed",
};
const ACTORS = { USER: "our staff", CUSTOMER: "the client", RIDER: "the rider", SYSTEM: "the system" };

function History({ order }: { order: OrderWithHistory }) {
  return (
    <section className="mt-4 border-t border-zinc-200 pt-4">
      <h3 className="mb-2 text-sm font-bold">History</h3>
      <ol className="space-y-1 text-sm">
        {order.events.map((event) => (
          <li key={event.id} className="flex justify-between gap-2">
            <span>
              {EVENTS[event.type] ?? event.type} by {ACTORS[event.actorType]}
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
