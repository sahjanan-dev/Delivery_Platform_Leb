"use client";

import { useState, type FormEvent } from "react";
import type { Language } from "@/app/generated/prisma/enums";
import { callApi, useLive, type Rider } from "../orders-api";
import type { Chosen } from "./rider-board";

// The form of one rider: a new one, or the details of an existing one with Stop / Bring back.

const INPUT = "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base";
const PRIMARY = "min-h-11 rounded-lg bg-emerald-700 px-4 font-bold text-white disabled:opacity-60";
const SECONDARY = "min-h-11 rounded-lg border border-zinc-300 bg-white px-4 font-medium disabled:opacity-60";
const HINT = "mt-1 block font-normal text-zinc-600";

const LANGUAGES: Record<Language, string> = { ar: "Arabic", en: "English", fr: "French" };

export type Notice = { tone: "good" | "bad"; text: string };
const FIELDS = ["name", "phone", "language", "payPercent"] as const;
type Fields = Pick<Rider, (typeof FIELDS)[number]>;
type Change = Partial<Fields & { active: boolean }>;

// The same defaults as the database
const NEW_RIDER: Fields = { name: "", phone: "", language: "ar", payPercent: 80 };

type Props = {
  id: Chosen;
  version: number;
  notice: Notice | null;
  onNotice: (notice: Notice | null) => void;
  onClose: () => void;
  onAdded: (id: number) => void;
  onChanged: () => void;
};

export function RiderPanel({ id, notice, onClose, ...rest }: Props) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4">
      <div className="mb-3 flex items-center gap-3">
        <h2 className="text-xl font-bold">{id === "new" ? "New rider" : "Rider details"}</h2>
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
      {id === "new" ? <AddRider {...rest} /> : <EditRider id={id} {...rest} />}
    </div>
  );
}

function AddRider({ onNotice, onAdded }: Pick<Props, "onNotice" | "onAdded">) {
  const [sending, setSending] = useState(false);

  async function add(fields: Fields) {
    onNotice(null);
    setSending(true);
    const result = await callApi<Rider>("/api/riders", fields);
    setSending(false);
    if (result.ok) onAdded(result.data.id);
    else onNotice({ tone: "bad", text: result.error.message });
  }

  return <RiderForm start={NEW_RIDER} submitLabel="Add the rider" sending={sending} onSubmit={add} />;
}

function EditRider({ id, version, onNotice, onChanged }: Pick<Props, "version" | "onNotice" | "onChanged"> & { id: number }) {
  const { data: rider, error } = useLive<Rider>(`/api/riders/${id}`, version);
  const [sending, setSending] = useState(false);

  // seen: the old values of the changed fields. The server refuses the change if another admin changed them meanwhile.
  async function change(fields: Change, seen: Change, done: string) {
    onNotice(null);
    setSending(true);
    const result = await callApi<Rider>(`/api/riders/${id}`, { ...fields, seen }, "PATCH");
    setSending(false);
    onNotice(result.ok ? { tone: "good", text: done } : { tone: "bad", text: result.error.message });
    // After another admin's change, the form starts again from the new details.
    // After any other refusal nothing changed, and what was typed stays.
    if (result.ok || result.error.code === "RIDER_CHANGED") onChanged();
  }

  // Only the changed fields are sent, so an old screen does not undo what another admin changed
  function save(fields: Fields, start: Fields) {
    const changed = FIELDS.filter((field) => fields[field] !== start[field]);
    const only = (from: Fields): Change => Object.fromEntries(changed.map((field) => [field, from[field]]));
    const saved = { ...start, phone: start.phone.replace("+", "") }; // the form adds the +
    if (changed.length === 0) onNotice({ tone: "good", text: "Nothing to save: no detail was changed." });
    else void change(only(fields), only(saved), "Saved.");
  }

  return (
    <>
      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error.message} {rider && "These details may be out of date."}
        </p>
      )}
      {!rider && !error && <p className="text-zinc-600">Loading…</p>}
      {rider && (
        <>
          {/* key: when the saved details change, the form starts again from them */}
          <RiderForm
            key={JSON.stringify([rider.name, rider.phone, rider.language, rider.payPercent])}
            start={{ ...rider, phone: `+${rider.phone}` }}
            submitLabel="Save"
            sending={sending}
            onSubmit={save}
          />
          <StopRider key={String(rider.active)} rider={rider} sending={sending} change={change} />
        </>
      )}
    </>
  );
}

type FormProps = {
  start: Fields;
  submitLabel: string;
  sending: boolean;
  onSubmit: (fields: Fields, start: Fields) => void;
};

function RiderForm({ start, submitLabel, sending, onSubmit }: FormProps) {
  const [name, setName] = useState(start.name);
  const [phone, setPhone] = useState(start.phone);
  const [language, setLanguage] = useState(start.language);
  const [payPercent, setPayPercent] = useState(String(start.payPercent));

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ name: name.trim(), phone: phone.trim(), language, payPercent: Number(payPercent) }, start);
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block text-sm font-medium">
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          pattern=".*\S.*"
          title="Write the rider's name"
          maxLength={100}
          dir="auto"
          autoComplete="off"
          className={INPUT}
        />
      </label>
      <label className="block text-sm font-medium">
        Phone number
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          required
          type="tel"
          maxLength={30}
          autoComplete="off"
          placeholder="70 123 456"
          className={INPUT}
        />
        <span className={HINT}>Write a foreign number with + and its country code.</span>
      </label>
      <label className="block text-sm font-medium">
        Language of the rider&apos;s page
        <select value={language} onChange={(e) => setLanguage(e.target.value as Language)} className={INPUT}>
          {Object.entries(LANGUAGES).map(([code, words]) => (
            <option key={code} value={code}>
              {words}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm font-medium">
        Rider&apos;s share of the delivery fee (%)
        <input
          value={payPercent}
          onChange={(e) => setPayPercent(e.target.value)}
          required
          type="number"
          min={0}
          max={100}
          step={1}
          className={INPUT}
        />
        <span className={HINT}>A new share counts for the orders given after it is saved.</span>
      </label>
      <button type="submit" disabled={sending} className={PRIMARY}>
        {sending ? "Saving…" : submitLabel}
      </button>
    </form>
  );
}

type StopProps = { rider: Rider; sending: boolean; change: (fields: Change, seen: Change, done: string) => Promise<void> };

function StopRider({ rider, sending, change }: StopProps) {
  const [asking, setAsking] = useState(false);
  const { openOrders } = rider;

  if (!rider.active) {
    return (
      <div className="mt-5 space-y-3 border-t border-zinc-200 pt-4">
        <p className="text-sm">This rider is stopped and can&apos;t get new orders.</p>
        <button
          type="button"
          disabled={sending}
          onClick={() => void change({ active: true }, { active: false }, "The rider is back and can get orders.")}
          className={SECONDARY}
        >
          Bring back
        </button>
      </div>
    );
  }

  return (
    <div className="mt-5 space-y-3 border-t border-zinc-200 pt-4">
      {asking ? (
        <>
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            They won&apos;t get new orders. You can bring them back later.
            {openOrders > 0 &&
              ` They still have ${openOrders} open ${openOrders === 1 ? "order" : "orders"}, which stay with them: give them to another rider on the Orders page if needed.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={sending}
              onClick={() => void change({ active: false }, { active: true }, "The rider is stopped.")}
              className="min-h-11 rounded-lg bg-red-700 px-4 font-bold text-white disabled:opacity-60"
            >
              Yes, stop them
            </button>
            <button type="button" disabled={sending} onClick={() => setAsking(false)} className={SECONDARY}>
              Keep them active
            </button>
          </div>
        </>
      ) : (
        <button type="button" onClick={() => setAsking(true)} className={SECONDARY}>
          Stop this rider
        </button>
      )}
    </div>
  );
}
