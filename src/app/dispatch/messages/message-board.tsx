"use client";

import { useState, type FormEvent } from "react";
import type { ConversationMessage, WaitingClient } from "@/types/conversation-type";
import { callApi, timeWords, useLive, type Json } from "../orders-api";

// The clients the bot left to our staff. They answer here, hear the voice notes and see the photos.
// Once the client is helped, "Back to bot" lets the bot speak to them again.

type Waiting = Json<WaitingClient>;
type Message = Json<ConversationMessage>;
type Notice = { good: boolean; text: string };

export function MessageBoard() {
  const [version, setVersion] = useState(0);
  const { data, error } = useLive<{ data: Waiting[] }>("/api/conversations", version);
  const [notice, setNotice] = useState<Notice | null>(null);

  return (
    <main className="mx-auto w-full max-w-2xl p-4">
      <h1 className="mb-1 text-2xl font-bold">Messages</h1>
      <p className="mb-4 text-sm text-zinc-600">
        These clients wait for one of us. The bot says nothing to them until you tap Back to bot, or 12 hours pass.
      </p>

      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error.message} {data && "The list may be out of date."}
        </p>
      )}
      {notice && <NoticeLine notice={notice} />}
      {!data && !error && <p className="text-zinc-600">Loading…</p>}
      {data?.data.length === 0 && (
        <p className="rounded-xl border border-zinc-200 bg-white p-4 text-zinc-600">No client is waiting.</p>
      )}

      {/* key: the answer being typed stays with its client when the list changes */}
      <ul className="space-y-3">
        {data?.data.map((client) => (
          <Conversation
            key={client.clientId}
            client={client}
            onBackToBot={setNotice}
            onChanged={() => setVersion((n) => n + 1)}
          />
        ))}
      </ul>
    </main>
  );
}

function NoticeLine({ notice }: { notice: Notice }) {
  return (
    <p
      role="status"
      className={`mb-3 rounded-lg p-3 text-sm ${notice.good ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}
    >
      {notice.text}
    </p>
  );
}

type ConversationProps = { client: Waiting; onBackToBot: (notice: Notice) => void; onChanged: () => void };

function Conversation({ client, onBackToBot, onChanged }: ConversationProps) {
  const { clientId, waId, lastInboundAt, messages } = client;
  const name = client.name ?? `+${waId}`;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function send(path: "reply" | "back-to-bot", body: object): Promise<boolean> {
    setProblem(null);
    setSending(true);
    const result = await callApi(`/api/conversations/${clientId}/${path}`, body);
    setSending(false);
    if (!result.ok) setProblem(result.error.message);
    onChanged();
    return result.ok;
  }

  async function reply(e: FormEvent) {
    e.preventDefault();
    if (await send("reply", { text })) setText(""); // refused: the text stays, to try again
  }

  async function backToBot() {
    if (await send("back-to-bot", { seen: { lastInboundAt } })) {
      onBackToBot({ good: true, text: `The bot answers ${name} again.` });
    }
  }

  return (
    <li className="rounded-xl border border-zinc-200 bg-white p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 truncate font-bold">
          <bdi>{name}</bdi>
        </h2>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${client.answered ? "bg-zinc-100 text-zinc-700" : "bg-red-100 text-red-800"}`}
        >
          {client.answered ? "Answered" : "Needs an answer"}
        </span>
      </div>

      <ul className="my-3 space-y-2 text-sm">
        {messages.map((message) => (
          <MessageLine key={message.id} clientId={clientId} message={message} />
        ))}
      </ul>

      {problem && <NoticeLine notice={{ good: false, text: problem }} />}
      <form onSubmit={reply} className="mb-3 flex items-end gap-2">
        <label className="flex-1 text-sm font-medium">
          Your answer
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            required
            maxLength={4000} // like staffReply on the server
            rows={2}
            dir="auto"
            className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base"
          />
        </label>
        <button
          type="submit"
          disabled={sending || !text.trim()}
          className="min-h-11 rounded-lg bg-emerald-700 px-4 font-bold text-white disabled:opacity-60"
        >
          Send
        </button>
      </form>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={sending} onClick={backToBot} className={BUTTON}>
          Back to bot
        </button>
        <a href={`tel:+${waId}`} className={BUTTON}>
          Call +{waId}
        </a>
      </div>
    </li>
  );
}

const BUTTON =
  "inline-flex min-h-11 items-center rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium disabled:opacity-60";

const SIDES: Record<Message["from"], string> = {
  client: "mr-auto bg-zinc-100",
  bot: "ml-auto border border-zinc-200 bg-white text-zinc-600",
  staff: "ml-auto bg-emerald-50 text-emerald-950",
};

function MessageLine({ clientId, message }: { clientId: number; message: Message }) {
  const { from, type, text, staffName, hasFile, failed, createdAt } = message;
  return (
    <li className={`w-fit max-w-[85%] rounded-lg px-3 py-2 ${SIDES[from]}`}>
      {hasFile && <ClientFile url={`/api/conversations/${clientId}/media/${message.id}`} type={type} name={text} />}
      {text && !(hasFile && type === "document") && (
        <p dir="auto" className="wrap-break-word whitespace-pre-line">
          {text}
        </p>
      )}
      {!text && !hasFile && <p>{type === "location" ? "📍 Location" : type}</p>}
      <p className="mt-1 text-xs text-zinc-600">
        {from !== "client" && (
          <>
            <bdi>{from === "bot" ? "Bot" : (staffName ?? "Our staff")}</bdi> ·{" "}
          </>
        )}
        <time dateTime={createdAt}>{timeWords(createdAt)}</time>
        {failed && <span className="font-bold text-red-800"> · Not sent</span>}
      </p>
    </li>
  );
}

// The server gets the file from WhatsApp when it is opened. preload none: a voice note is fetched only when played.
function ClientFile({ url, type, name }: { url: string; type: string; name: string | null }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <p>This {FILE_WORDS[type] ?? "file"} can&apos;t be opened. WhatsApp keeps files for 7 days only.</p>;
  const onError = () => setMissing(true);

  if (type === "audio") {
    return <audio controls preload="none" src={url} onError={onError} aria-label="Voice note" className="w-72 max-w-full" />;
  }
  if (type === "video") {
    return <video controls preload="none" src={url} onError={onError} aria-label="Video" className="max-h-80 max-w-full rounded-lg" />;
  }
  if (type === "image") {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer">
        {/* A private photo behind the login: next/image would fetch it without the cookie */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="Photo from the client" loading="lazy" onError={onError} className="mb-1 max-h-80 max-w-full rounded-lg" />
      </a>
    );
  }
  return (
    <a href={url} className="font-medium text-emerald-800 underline">
      📄 <bdi>{name ?? "File"}</bdi>
    </a>
  );
}

const FILE_WORDS: Record<string, string> = { audio: "voice note", video: "video", image: "photo" };
