"use client";

import { useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import type { OrderFormPrice, OrderFormQuote, OrderFormView } from "@/types/orderForm-type";
import type { ParcelSize } from "@/app/generated/prisma/enums";
import type { Point } from "./map-picker";
import { errorText, TEXTS, type Texts } from "./texts";

// The order form in three steps: pickup, drop-off, details. The API is described in docs/api/order-form.md.

const MapPicker = dynamic(() => import("./map-picker"), {
  ssr: false,
  loading: () => <div className="h-[45vh] min-h-64 w-full animate-pulse rounded-xl bg-zinc-200" />,
});

const PLACE_FIELDS = ["building", "floor", "apartment", "landmark", "details"] as const;
type PlaceField = (typeof PLACE_FIELDS)[number];
// written: the client writes the address instead of using the map
type Place = { written: boolean; point: Point | null } & Record<PlaceField, string>;

const EMPTY_PLACE: Place = {
  written: false,
  point: null,
  building: "",
  floor: "",
  apartment: "",
  landmark: "",
  details: "",
};
const SIZES: ParcelSize[] = ["S", "M", "L"];

type ApiError = { code: string; fields: string[] };
type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

// Never throws: no network and an answer that is not JSON become the code "OTHER".
async function callApi<T>(url: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(
      url,
      body === undefined
        ? undefined
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    );
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    const details: { path: string }[] = data?.error?.details ?? [];
    return { ok: false, error: { code: data?.error?.code ?? "OTHER", fields: details.map((d) => d.path) } };
  } catch {
    return { ok: false, error: { code: "OTHER", fields: [] } };
  }
}

// The API refuses empty texts, so a field left empty is not sent (JSON drops undefined)
const filled = (text: string) => text.trim() || undefined;

// A pin left on the map before choosing to write is not sent: it could be a wrong tap, and would give a wrong fee
function placeBody({ written, point, ...texts }: Place) {
  return { ...(written ? null : point), ...Object.fromEntries(PLACE_FIELDS.map((field) => [field, filled(texts[field])])) };
}

// The fee between the two pins, as soon as both are there.
//   undefined -> still asking, or we couldn't ask: the client gets the price after sending anyway
//   null      -> our staff will set it
function useFee(url: string, pickup: Point | null, dropoff: Point | null): string | null | undefined {
  const pins = pickup && dropoff ? JSON.stringify({ pickup, dropoff }) : null;
  const [answer, setAnswer] = useState<{ pins: string; priceUsd: string | null } | null>(null);

  useEffect(() => {
    if (!pins) return;
    let stale = false;
    // A short wait, so moving the pin a few times asks once
    const timer = setTimeout(async () => {
      const result = await callApi<OrderFormPrice>(`${url}/price`, JSON.parse(pins));
      if (!stale && result.ok) setAnswer({ pins, priceUsd: result.data.priceUsd });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [url, pins]);

  // The answer for an old pin is never shown
  return answer && answer.pins === pins ? answer.priceUsd : undefined;
}

export function OrderForm({ token }: { token: string }) {
  const url = `/api/order-forms/${encodeURIComponent(token)}`;
  const [loaded, setLoaded] = useState<ApiResult<OrderFormView> | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    callApi<OrderFormView>(url).then((result) => {
      if (!stale) setLoaded(result);
    });
    return () => {
      stale = true;
    };
  }, [url, attempt]);

  // Until the form is loaded we don't know the client's language
  if (!loaded) return <Message t={TEXTS.en} text={TEXTS.en.loading} />;
  if (!loaded.ok) {
    const { code } = loaded.error;
    const final = ["NOT_FOUND", "FORM_EXPIRED", "FORM_SUBMITTED", "FORBIDDEN"].includes(code);
    return (
      <Screen>
        {(["ar", "en"] as const).map((lang) => (
          <p key={lang} lang={lang} dir={lang === "ar" ? "rtl" : "ltr"} className="mb-3 text-lg">
            {errorText(TEXTS[lang], code)}
          </p>
        ))}
        {!final && (
          <button
            type="button"
            className={PRIMARY}
            onClick={() => {
              setLoaded(null);
              setAttempt((n) => n + 1);
            }}
          >
            {TEXTS.ar.retry} · {TEXTS.en.retry}
          </button>
        )}
      </Screen>
    );
  }
  return <Steps url={url} form={loaded.data} />;
}

function Steps({ url, form }: { url: string; form: OrderFormView }) {
  const t = TEXTS[form.language];
  const errand = form.service === "errand";

  const [step, setStep] = useState(0);
  const [pickup, setPickup] = useState<Place>(EMPTY_PLACE);
  const [dropoff, setDropoff] = useState<Place>(EMPTY_PLACE);
  const [size, setSize] = useState<ParcelSize | null>(null);
  const [items, setItems] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [quote, setQuote] = useState<OrderFormQuote | null>(null);
  const [closed, setClosed] = useState<string | null>(null); // the link can't be used any more

  // Buy & bring and a written address always wait for our staff, so there is nothing to ask the server
  const byStaff = errand || pickup.written || dropoff.written;
  const liveFee = useFee(url, byStaff ? null : pickup.point, byStaff ? null : dropoff.point);
  const fee = byStaff ? null : liveFee;

  function goTo(nextStep: number) {
    setStep(nextStep);
    setError(null);
    window.scrollTo({ top: 0 });
  }

  // "Put the pin first" makes no sense any more once they choose to write
  const changePlace = (set: (place: Place) => void) => (place: Place) => {
    setError(null);
    set(place);
  };

  async function submit() {
    if (!errand && !size) return setError(t.sizeNeeded);
    if (errand && !items.trim()) return setError(t.itemsNeeded);

    setError(null);
    setSending(true);
    const result = await callApi<OrderFormQuote>(`${url}/submit`, {
      pickup: placeBody(pickup),
      dropoff: placeBody(dropoff),
      size: size ?? undefined,
      items: filled(items),
      recipientName: filled(recipientName),
      recipientPhone: filled(recipientPhone),
      notes: filled(notes),
    });
    setSending(false);

    if (result.ok) return setQuote(result.data);
    const { code, fields } = result.error;
    const message = errorText(t, code);
    if (["NOT_FOUND", "FORM_EXPIRED", "FORM_SUBMITTED", "FORBIDDEN"].includes(code)) return setClosed(message);
    setError(fields.includes("recipientPhone") ? t.badPhone : message);
  }

  function onSubmit() {
    if (step === 2) return void submit();
    const place = step === 0 ? pickup : dropoff;
    if (place.written && !place.details.trim()) return setError(t.addressNeeded);
    if (!place.written && !place.point) return setError(t.pinNeeded);
    goTo(step + 1);
  }

  if (closed) return <Message t={t} text={closed} />;
  if (quote) {
    const [title, text] = !quote.quoteSent
      ? [`${t.order} #${quote.orderId}`, t.notSent]
      : quote.priceUsd === null
        ? [t.priceLaterTitle, t.priceLater]
        : [t.sentTitle, t.sent];
    return (
      <Screen t={t}>
        <h1 className="text-2xl font-bold">{title}</h1>
        <dl className="my-5 rounded-xl border border-zinc-200 bg-white p-4">
          <div className="flex justify-between">
            <dt>{t.order}</dt>
            <dd dir="ltr">#{quote.orderId}</dd>
          </div>
          {quote.priceUsd !== null && (
            <div className="mt-2 flex justify-between text-lg font-bold">
              <dt>{t.fee}</dt>
              <dd dir="ltr">${quote.priceUsd}</dd>
            </div>
          )}
        </dl>
        <p className="text-lg">{text}</p>
      </Screen>
    );
  }

  const heading = [errand ? t.shop : t.pickup, t.dropoff, t.details][step];
  return (
    <Screen t={t}>
      <p className="text-sm text-zinc-600">
        {form.clientName && `${t.hello} ${form.clientName} · `}
        {errand ? t.errandTitle : t.packageTitle} · {t.step} {step + 1}/3
      </p>
      <h1 className="mb-4 mt-1 text-2xl font-bold">{heading}</h1>

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        {/* key: each place gets its own map */}
        {step === 0 && <PlaceStep key="pickup" t={t} place={pickup} onChange={changePlace(setPickup)} />}
        {step === 1 && <PlaceStep key="dropoff" t={t} place={dropoff} onChange={changePlace(setDropoff)} />}
        {step === 2 && (
          <>
            {!errand && (
              <fieldset className="mb-4">
                <legend className="mb-1 text-sm font-medium">{t.size}</legend>
                <div className="grid grid-cols-3 gap-2">
                  {SIZES.map((s) => (
                    <label
                      key={s}
                      className="flex min-h-12 cursor-pointer items-center justify-center rounded-lg border border-zinc-300 bg-white has-checked:border-emerald-700 has-checked:bg-emerald-50 has-checked:font-bold has-focus-visible:outline-2 has-focus-visible:outline-emerald-700"
                    >
                      <input
                        type="radio"
                        name="size"
                        className="sr-only"
                        checked={size === s}
                        onChange={() => setSize(s)}
                      />
                      {t[`size${s}`]}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <Field
              t={t}
              label={errand ? t.itemsErrand : t.itemsPackage}
              value={items}
              onChange={setItems}
              required={errand}
              long
            />
            <Field t={t} label={t.recipientName} value={recipientName} onChange={setRecipientName} />
            <Field t={t} label={t.recipientPhone} value={recipientPhone} onChange={setRecipientPhone} phone />
            <Field t={t} label={t.notes} value={notes} onChange={setNotes} long />
          </>
        )}

        {/* On the drop-off step only once the pin gives an answer. aria-live: read aloud when it changes */}
        <div aria-live="polite">
          {fee !== undefined && (step === 2 || (step === 1 && !byStaff)) && (
            <p className="mb-4 flex justify-between gap-3 rounded-lg bg-emerald-50 p-3 font-medium text-emerald-900">
              {fee === null ? (
                t.priceLater
              ) : (
                <>
                  <span>{t.fee}</span>
                  <span dir="ltr" className="font-bold">
                    ${fee}
                  </span>
                </>
              )}
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="mb-4 rounded-lg bg-red-50 p-3 text-red-800">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          {step > 0 && (
            <button
              type="button"
              disabled={sending}
              onClick={() => goTo(step - 1)}
              className="min-h-12 rounded-lg border border-zinc-300 bg-white px-5 font-medium disabled:opacity-60"
            >
              {t.back}
            </button>
          )}
          <button type="submit" disabled={sending} className={PRIMARY}>
            {step < 2 ? t.next : sending ? t.sending : t.send}
          </button>
        </div>
      </form>
    </Screen>
  );
}

function PlaceStep({ t, place, onChange }: { t: Texts; place: Place; onChange: (place: Place) => void }) {
  const field = (name: PlaceField) => ({
    t,
    value: place[name],
    onChange: (text: string) => onChange({ ...place, [name]: text }),
  });
  return (
    <>
      <div className="mb-3 grid grid-cols-2 gap-2">
        {[false, true].map((written) => (
          <button
            key={String(written)}
            type="button"
            aria-pressed={place.written === written}
            onClick={() => onChange({ ...place, written })}
            className="min-h-12 rounded-lg border border-zinc-300 bg-white px-2 font-medium aria-pressed:border-emerald-700 aria-pressed:bg-emerald-50 aria-pressed:font-bold"
          >
            {written ? t.writeAddress : t.useMap}
          </button>
        ))}
      </div>
      {place.written ? (
        <>
          <p className="mb-3 text-sm text-zinc-600">{t.writeHint}</p>
          <Field label={t.address} {...field("details")} required long />
        </>
      ) : (
        <MapPicker t={t} value={place.point} onChange={(point) => onChange({ ...place, point })} />
      )}
      <div className="mt-4">
        <Field label={t.building} {...field("building")} />
        <div className="grid grid-cols-2 gap-2">
          <Field label={t.floor} {...field("floor")} />
          <Field label={t.apartment} {...field("apartment")} />
        </div>
        <Field label={t.landmark} {...field("landmark")} />
        {!place.written && <Field label={t.placeDetails} {...field("details")} long />}
      </div>
    </>
  );
}

// ---------- Small pieces ----------

const PRIMARY = "min-h-12 w-full rounded-lg bg-emerald-700 px-5 font-bold text-white disabled:opacity-60";

// The lengths are the API's: 100 characters, 500 for the long texts. text-base: iPhones zoom in on smaller inputs.
function Field({
  t,
  label,
  value,
  onChange,
  required = false,
  long = false,
  phone = false,
}: {
  t: Texts;
  label: string;
  value: string;
  onChange: (text: string) => void;
  required?: boolean;
  long?: boolean;
  phone?: boolean;
}) {
  const shared = {
    value,
    required,
    className: "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-base",
  };
  return (
    <label className="mb-4 block text-sm font-medium">
      {label}
      {!required && <span className="font-normal text-zinc-500"> ({t.optional})</span>}
      {long ? (
        <textarea {...shared} rows={2} maxLength={500} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input
          {...shared}
          maxLength={100}
          type={phone ? "tel" : "text"}
          dir={phone ? "ltr" : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </label>
  );
}

function Screen({ t = TEXTS.en, children }: { t?: Texts; children: ReactNode }) {
  const lang = t === TEXTS.ar ? "ar" : t === TEXTS.fr ? "fr" : "en";
  return (
    <div lang={lang} dir={lang === "ar" ? "rtl" : "ltr"} className="flex-1 bg-zinc-50 text-zinc-900 scheme-light">
      <main className="mx-auto w-full max-w-lg px-4 py-6">{children}</main>
    </div>
  );
}

function Message({ t, text }: { t: Texts; text: string }) {
  return (
    <Screen t={t}>
      <p className="text-lg">{text}</p>
    </Screen>
  );
}
