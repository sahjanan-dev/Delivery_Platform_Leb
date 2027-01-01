"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Language } from "@/app/generated/prisma/enums";
import type { RiderOrderView, RiderPlace } from "@/types/riderOrder-type";
import { ProofCamera, type Shot } from "./proof-camera";
import { errorText, TEXTS, type Texts } from "./texts";

// The rider's page for one order: where to go, whom to call, what to collect, and one big button for the next step.
// The API is described in docs/api/rider-order.md.

type Order = Omit<RiderOrderView, "codLbp"> & { codLbp: string | null }; // a BigInt arrives as a text
type ApiResult = { ok: true; data: Order } | { ok: false; code: string };

// After these the link can't be used any more
const FINAL = ["NOT_FOUND", "ORDER_FINISHED", "LINK_STOPPED"];

// With a very weak signal a call can hang for ever: after this the rider can try again
const TIMEOUT_MS = 90_000;

// Never throws: no network, no answer in time and an answer that is not JSON become the code "OTHER"
// A form (the last step, with its photo) is sent as it is, anything else as JSON.
async function callApi(url: string, body?: object): Promise<ApiResult> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  const request: RequestInit =
    body === undefined
      ? { cache: "no-store" }
      : body instanceof FormData
        ? { method: "POST", body }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  try {
    const res = await fetch(url, { ...request, signal: abort.signal });
    const data = await res.json();
    return res.ok ? { ok: true, data } : { ok: false, code: data?.error?.code ?? "OTHER" };
  } catch {
    return { ok: false, code: "OTHER" };
  } finally {
    clearTimeout(timer);
  }
}

const isFinished = (order: Order | null) => order?.status === "delivered" || order?.status === "failed";

export function RiderOrder({ token }: { token: string }) {
  const url = `/api/rider-orders/${encodeURIComponent(token)}`;
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null); // an error code
  const [sending, setSending] = useState(false);
  const [unsent, setUnsent] = useState(false); // the last step did not reach us: the rider can send it again
  const finished = isFinished(order);

  const show = useCallback((result: ApiResult) => {
    if (result.ok) setOrder(result.data);
    setError(result.ok ? null : result.code);
  }, []);

  // Loads the order, and again each time the rider comes back to the page (from the map or a call):
  // our staff may have changed it. Not once it is finished: the link has stopped, and the thank-you must stay.
  useEffect(() => {
    if (finished) return;
    let stale = false;
    const load = () => {
      void callApi(url).then((result) => {
        if (!stale) show(result);
      });
    };
    const loadIfVisible = () => {
      if (!document.hidden) load();
    };
    load();
    document.addEventListener("visibilitychange", loadIfVisible);
    return () => {
      stale = true;
      document.removeEventListener("visibilitychange", loadIfVisible);
    };
  }, [url, finished, show]);

  // The page says "delivered" only when the server answers so, and the server does it only once the photo is saved.
  // Until then the form stays as it is, with its photo, so the rider can send it again when the signal is back.
  // Sending twice is safe: if the first one did arrive and only its answer was lost, the order is already finished.
  async function send(body: object) {
    setSending(true);
    setUnsent(false);
    setError(null);
    const result = await callApi(`${url}/status`, body);
    if (!result.ok && result.code === "CONFLICT") {
      // Show the order as it is now, next to the message
      const now = await callApi(url);
      show(now);
      if (now.ok) setError("CONFLICT");
    } else if (!result.ok && !FINAL.includes(result.code) && result.code !== "VALIDATION") {
      setUnsent(true); // no signal, or a problem on our side
    } else show(result);
    setSending(false);
  }

  // Without an order we don't know the rider's language, so errors are shown in Arabic and English
  if (error && (!order || FINAL.includes(error))) {
    return (
      <Screen lang={order?.language ?? "en"}>
        {(order ? [order.language] : (["ar", "en"] as const)).map((lang) => (
          <p key={lang} lang={lang} dir={lang === "ar" ? "rtl" : "ltr"} className="mb-3 text-lg">
            {errorText(TEXTS[lang], error)}
          </p>
        ))}
        {!FINAL.includes(error) && (
          <button type="button" className={PRIMARY} onClick={() => void callApi(url).then(show)}>
            {TEXTS.ar.retry} · {TEXTS.en.retry}
          </button>
        )}
      </Screen>
    );
  }
  if (!order) return <Screen lang="en">{TEXTS.en.loading}</Screen>;

  const t = TEXTS[order.language];
  if (finished) {
    return (
      <Screen lang={order.language}>
        <p className="mb-1 text-zinc-600">
          {t.order} <bdi>#{order.orderId}</bdi>
        </p>
        <h1 className="text-2xl font-bold">{order.status === "delivered" ? t.doneDelivered : t.doneFailed}</h1>
      </Screen>
    );
  }

  const errand = order.service === "errand";
  return (
    <Screen lang={order.language}>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">
          {t.order} <bdi>#{order.orderId}</bdi>
        </h1>
        <span className="rounded-full bg-emerald-100 px-3 py-1 text-sm font-medium text-emerald-900">
          {order.status === "picked_up" ? t.statusPickedUp : t.statusAssigned}
        </span>
      </div>

      <div className="space-y-3">
        <PlaceCard t={t} title={errand ? t.shop : t.pickup} place={order.pickup}>
          {!errand && <Person t={t} label={t.client} name={order.clientName} phone={order.clientPhone} />}
        </PlaceCard>
        <PlaceCard t={t} title={t.dropoff} place={order.dropoff}>
          <Person t={t} label={t.recipient} name={order.recipientName} phone={order.recipientPhone} />
          {errand && <Person t={t} label={t.client} name={order.clientName} phone={order.clientPhone} />}
        </PlaceCard>
        <dl className={`${CARD} space-y-2`}>
          <Row label={errand ? t.errand : t.package}>{order.size && `${t.size}: ${order.size}`}</Row>
          {order.items && <Row label={errand ? t.toBuy : t.contents}>{order.items}</Row>}
          {order.notes && <Row label={t.notes}>{order.notes}</Row>}
          {order.priceUsd && (
            <Row label={t.fee}>
              <bdi>${order.priceUsd}</bdi>
            </Row>
          )}
          {(order.codUsd || order.codLbp) && (
            <Row label={t.cash}>
              <b dir="ltr" className="inline-block">
                {[order.codUsd && `$${order.codUsd}`, order.codLbp && `${Number(order.codLbp).toLocaleString("en-US")} LBP`]
                  .filter(Boolean)
                  .join(" + ")}
              </b>
            </Row>
          )}
        </dl>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-red-800">
          {errorText(t, error)}
        </p>
      )}
      {/* key: after each step the buttons start again */}
      <Steps key={order.status} t={t} order={order} sending={sending} unsent={unsent} send={send} />
    </Screen>
  );
}

// ---------- The next step ----------

// Saved in English, because our staff read it. The rider sees it in their language.
const REASONS = {
  noAnswer: "Nobody answered",
  wrongAddress: "Wrong address",
  refused: "They refused it",
  noCash: "They could not pay",
} as const;
type Reason = keyof typeof REASONS | "other";

// The last step: what happened as JSON, and the photo next to it
function withProof(step: object, { photo, location }: Shot): FormData {
  const form = new FormData();
  form.set("step", JSON.stringify({ ...step, location }));
  form.set("photo", photo, "proof.jpg");
  return form;
}

type StepsProps = {
  t: Texts;
  order: Order;
  sending: boolean;
  unsent: boolean;
  send: (body: object) => Promise<void>;
};

// Shown right above the button the rider taps again
function Unsent({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">
      {children}
    </p>
  );
}

function Steps({ t, order, sending, unsent, send }: StepsProps) {
  const [mode, setMode] = useState<"deliver" | "fail" | null>(null);

  if (order.status === "assigned") {
    return (
      <div className="mt-5 space-y-3">
        {unsent && <Unsent>{t.notSent}</Unsent>}
        <button
          type="button"
          disabled={sending}
          onClick={() => send({ status: "picked_up" })}
          className={PRIMARY}
        >
          {sending ? t.sending : t.pickedUp}
        </button>
      </div>
    );
  }
  const close = () => setMode(null);
  if (mode === "deliver") return <DeliverForm t={t} order={order} sending={sending} unsent={unsent} send={send} close={close} />;
  if (mode === "fail") return <FailForm t={t} sending={sending} unsent={unsent} send={send} close={close} />;
  return (
    <div className="mt-5 space-y-3">
      <button type="button" onClick={() => setMode("deliver")} className={PRIMARY}>
        {t.delivered}
      </button>
      <button type="button" onClick={() => setMode("fail")} className={SECONDARY}>
        {t.failed}
      </button>
    </div>
  );
}

// Phones with an Arabic keyboard type ٠١٢ instead of 012, and ٫ for the decimal point
const toLatin = (text: string) =>
  text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".")
    .replace(/[\s٬]/g, "");

// The amounts are asked only when there are goods to be paid for. They start as the cash to collect.
function DeliverForm({ t, order, sending, unsent, send, close }: StepsProps & { close: () => void }) {
  const [usd, setUsd] = useState(order.codUsd ?? "");
  const [lbp, setLbp] = useState(order.codLbp ?? "");
  const [bad, setBad] = useState(false);
  const [shot, setShot] = useState<Shot | null>(null);
  const askCash = order.service === "errand" || order.codUsd !== null || order.codLbp !== null;

  function submit(e: FormEvent) {
    e.preventDefault();
    const collectedUsd = toLatin(usd).replace(",", ".");
    const collectedLbp = toLatin(lbp).replace(/,/g, "");
    if (!/^(\d{1,8}(\.\d{1,2})?)?$/.test(collectedUsd) || !/^\d{0,12}$/.test(collectedLbp)) return setBad(true);
    setBad(false);
    if (!shot) return;
    const step = {
      status: "delivered",
      ...(collectedUsd && { collectedUsd }),
      ...(collectedLbp && { collectedLbp }),
    };
    void send(withProof(step, shot));
  }

  return (
    <form onSubmit={submit} className={`${CARD} mt-5 space-y-3`}>
      {askCash && (
        <fieldset>
          <legend className="mb-2 font-medium">{t.collected}</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-sm">
              {t.dollars}
              <input
                value={usd}
                onChange={(e) => setUsd(e.target.value)}
                inputMode="decimal"
                autoComplete="off"
                dir="ltr"
                className={INPUT}
              />
            </label>
            <label className="text-sm">
              {t.pounds}
              <input
                value={lbp}
                onChange={(e) => setLbp(e.target.value)}
                inputMode="numeric"
                autoComplete="off"
                dir="ltr"
                className={INPUT}
              />
            </label>
          </div>
        </fieldset>
      )}
      <ProofCamera t={t} hint={t.photoDelivered} disabled={sending} onShot={setShot} />
      {bad && (
        <p role="alert" className="text-red-800">
          {t.badAmount}
        </p>
      )}
      {unsent && shot && <Unsent>{t.photoKept}</Unsent>}
      <button type="submit" disabled={sending || !shot} className={PRIMARY}>
        {sending ? t.sending : shot ? t.confirmDelivered : t.photoNeeded}
      </button>
      <button type="button" disabled={sending} onClick={close} className={SECONDARY}>
        {t.back}
      </button>
    </form>
  );
}

function FailForm({ t, sending, unsent, send, close }: Omit<StepsProps, "order"> & { close: () => void }) {
  const [reason, setReason] = useState<Reason | null>(null);
  const [text, setText] = useState("");
  const [missing, setMissing] = useState(false);
  const [shot, setShot] = useState<Shot | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const failReason = reason === "other" ? text.trim() : reason && REASONS[reason];
    setMissing(!failReason);
    if (failReason && shot) void send(withProof({ status: "failed", failReason }, shot));
  }

  return (
    <form onSubmit={submit} className={`${CARD} mt-5 space-y-3`}>
      <fieldset className="space-y-2">
        <legend className="mb-2 font-medium">{t.why}</legend>
        {([...Object.keys(REASONS), "other"] as Reason[]).map((key) => (
          <label
            key={key}
            className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border border-zinc-300 px-3 has-checked:border-emerald-700 has-checked:bg-emerald-50"
          >
            <input type="radio" name="reason" checked={reason === key} onChange={() => setReason(key)} />
            {t[key]}
          </label>
        ))}
      </fieldset>
      {reason === "other" && (
        <label className="block text-sm">
          {t.writeReason}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={500}
            rows={2}
            dir="auto"
            className={INPUT}
          />
        </label>
      )}
      <ProofCamera t={t} hint={t.photoFailed} disabled={sending} onShot={setShot} />
      {missing && (
        <p role="alert" className="text-red-800">
          {reason === "other" ? t.writeReason : t.reasonNeeded}
        </p>
      )}
      {unsent && shot && <Unsent>{t.photoKept}</Unsent>}
      <button
        type="submit"
        disabled={sending || !shot}
        className="min-h-14 w-full rounded-lg bg-red-700 px-5 text-lg font-bold text-white disabled:opacity-60"
      >
        {sending ? t.sending : shot ? t.confirmFailed : t.photoNeeded}
      </button>
      <button type="button" disabled={sending} onClick={close} className={SECONDARY}>
        {t.back}
      </button>
    </form>
  );
}

// ---------- Small pieces ----------

const CARD = "rounded-xl border border-zinc-200 bg-white p-4";
const PRIMARY = "min-h-14 w-full rounded-lg bg-emerald-700 px-5 text-lg font-bold text-white disabled:opacity-60";
const SECONDARY = "min-h-12 w-full rounded-lg border border-zinc-300 bg-white px-5 font-medium disabled:opacity-60";
const INPUT = "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-base";
const LINK =
  "inline-flex min-h-11 items-center rounded-lg border border-emerald-700 px-4 font-medium text-emerald-800";

function PlaceCard({ t, title, place, children }: { t: Texts; title: string; place: RiderPlace; children: ReactNode }) {
  const lines = [
    place.building,
    [place.floor && `${t.floor} ${place.floor}`, place.apartment && `${t.apartment} ${place.apartment}`]
      .filter(Boolean)
      .join(" · "),
    place.landmark,
    place.details,
  ].filter(Boolean);
  return (
    <section className={`${CARD} space-y-2`}>
      <h2 className="text-sm text-zinc-600">{title}</h2>
      {/* No area when the client wrote the address instead of using the map: it is in the lines below */}
      {(place.areaName || place.zone || lines.length === 0) && (
        <p className="text-lg font-bold">
          <bdi>{place.areaName ?? place.zone ?? "-"}</bdi>
        </p>
      )}
      {lines.map((line, i) => (
        <p key={i} className="wrap-break-word whitespace-pre-line">
          <bdi>{line}</bdi>
        </p>
      ))}
      {place.lat !== null && place.lng !== null && (
        <a
          href={`https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}`}
          target="_blank"
          rel="noopener noreferrer"
          className={LINK}
        >
          {t.map}
        </a>
      )}
      {children}
    </section>
  );
}

// Numbers are saved as digits with the country code first
function Person({ t, label, name, phone }: { t: Texts; label: string; name: string | null; phone: string | null }) {
  if (!name && !phone) return null;
  return (
    <div className="flex items-center justify-between gap-3 border-t border-zinc-200 pt-2">
      <p className="min-w-0 wrap-break-word">
        <span className="text-sm text-zinc-600">{label}: </span>
        <bdi>{name ?? `+${phone}`}</bdi>
      </p>
      {phone && (
        <a href={`tel:+${phone}`} className={`${LINK} shrink-0`}>
          {t.call}
        </a>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-zinc-600">{label}</dt>
      <dd className="wrap-break-word whitespace-pre-line">{children}</dd>
    </div>
  );
}

function Screen({ lang, children }: { lang: Language; children: ReactNode }) {
  return (
    <div lang={lang} dir={lang === "ar" ? "rtl" : "ltr"} className="flex-1 bg-zinc-50 text-zinc-900 scheme-light">
      <main className="mx-auto w-full max-w-lg px-4 py-6">{children}</main>
    </div>
  );
}
