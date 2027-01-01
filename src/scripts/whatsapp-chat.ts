import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { prisma } from "@/lib/prisma";
import { removeProofFile } from "@/lib/proof-files";

// A pretend WhatsApp on this computer, to try the bot by hand without Meta:
//
//   npm run chat        (stop "npm run dev" first: this starts the app itself)
//
// Then open http://localhost:4000 and write "hi". Two things happen there:
//   - what you write or tap is sent to our webhook as the JSON WhatsApp sends, signed with a test secret
//   - what the app sends to WhatsApp comes here instead of going to Meta (WHATSAPP_API_URL), and is shown in the chat
// Your .env is not changed, no message leaves this computer, and only a local database is accepted.

const CHAT_PORT = 4000;
// CHAT_APP_PORT and CHAT_APP_MODE=start: next to a running "npm run dev", on another port, with the built app
const APP_PORT = Number(process.env.CHAT_APP_PORT || 3000);
const APP = `http://localhost:${APP_PORT}`;
const PHONE = "96100000309"; // no Lebanese number starts with 00 after 961, so it belongs to nobody
const SECRET = randomUUID();
const NUMBER_ID = "local-chat";

type Message = { from: "client" | "bot"; text: string; buttons?: { id: string; title: string }[]; link?: { title: string; url: string } };
let messages: Message[] = [];

// ---------- What the client does ----------

async function toWebhook(content: object): Promise<void> {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "100000000000000",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "96100000000", phone_number_id: NUMBER_ID },
              contacts: [{ profile: { name: "Chat Test" }, wa_id: PHONE }],
              messages: [
                { from: PHONE, id: `wamid.chat-${randomUUID()}`, timestamp: String(Math.floor(Date.now() / 1000)), ...content },
              ],
            },
          },
        ],
      },
    ],
  });
  const signature = createHmac("sha256", SECRET).update(body, "utf8").digest("hex");
  const res = await fetch(`${APP}/api/whatsapp/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Hub-Signature-256": `sha256=${signature}` },
    body,
  });
  if (!res.ok) throw new Error(`The webhook answered ${res.status}: ${await res.text()}`);
}

// Forgets this pretend client and their orders, so the next "hi" is their first one
async function startOver(): Promise<void> {
  const client = { waId: PHONE };
  const ids = (await prisma.order.findMany({ where: { client }, select: { id: true } })).map((o) => o.id);
  const proofs = await prisma.deliveryProof.findMany({ where: { orderId: { in: ids } }, select: { file: true } });
  await prisma.$transaction([
    prisma.deliveryProof.deleteMany({ where: { orderId: { in: ids } } }),
    prisma.waMessage.deleteMany({ where: { waId: PHONE } }),
    prisma.order.deleteMany({ where: { client } }),
    prisma.client.deleteMany({ where: client }),
  ]);
  for (const { file } of proofs) if (file) await removeProofFile(file);
  messages = [];
}

// ---------- What the app sends to "Meta" ----------

type Outgoing = {
  to: string;
  text?: { body: string };
  interactive?: {
    body: { text: string };
    action: { buttons?: { reply: { id: string; title: string } }[]; parameters?: { display_text: string; url: string } };
  };
};

function receive({ to, text, interactive }: Outgoing): void {
  if (to !== PHONE) return; // another client of the board: nobody is there to read it
  const link = interactive?.action.parameters;
  messages.push({
    from: "bot",
    text: text?.body ?? interactive?.body.text ?? "",
    buttons: interactive?.action.buttons?.map((b) => b.reply),
    link: link && { title: link.display_text, url: link.url },
  });
}

// The files of the pretend client. The app asks for them by id, like it asks Meta.
// The voice note is two beeps, made here: a WAV file is a short header and then the sound.
function beeps(): Buffer {
  const rate = 8000;
  const sound = Buffer.alloc(rate * 2, 128); // 2 seconds of silence, 8 bits
  for (let i = 0; i < sound.length; i++) {
    if (i % rate < rate / 2) sound[i] = 128 + Math.round(40 * Math.sin((2 * Math.PI * 440 * i) / rate));
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + sound.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // not compressed
  header.writeUInt16LE(1, 22); // one channel
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36);
  header.writeUInt32LE(sound.length, 40);
  return Buffer.concat([header, sound]);
}
const FILES: Record<string, { mime: string; read: () => Buffer }> = {
  "chat-audio": { mime: "audio/wav", read: beeps },
  "chat-image": { mime: "image/jpeg", read: () => readFileSync("src/scripts/demo-photo.jpg") },
};

// ---------- The page and its server ----------

async function readJson(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

const answer = (res: ServerResponse, status: number, data: unknown) =>
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(data));

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = req.url ?? "/";
  if (req.method === "GET" && url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE);
    return;
  }
  if (req.method === "GET" && url === "/state") {
    const orders = await prisma.order.findMany({
      where: { client: { waId: PHONE } },
      select: { id: true, status: true },
      orderBy: { id: "desc" },
    });
    return void answer(res, 200, { messages, orders: orders.map((o) => ({ ...o, url: `${APP}/dispatch?tab=all&order=${o.id}` })) });
  }
  const fileId = req.method === "GET" ? url.split("/").pop()!.split("?")[0] : "";
  if (Object.hasOwn(FILES, fileId)) {
    const { mime, read } = FILES[fileId];
    if (!url.startsWith("/files/")) {
      return void answer(res, 200, { url: `http://localhost:${CHAT_PORT}/files/${fileId}`, mime_type: mime, id: fileId });
    }
    const file = read();
    res.writeHead(200, { "Content-Type": mime, "Content-Length": file.length }).end(file);
    return;
  }
  // Only JSON: another website open in the browser can't post here
  if (req.method !== "POST" || !req.headers["content-type"]?.startsWith("application/json")) {
    return void answer(res, 404, { error: "Not found" });
  }
  const body = await readJson(req);
  if (url === `/${process.env.WHATSAPP_API_VERSION ?? "v23.0"}/${NUMBER_ID}/messages`) {
    receive(body);
    return void answer(res, 200, { messaging_product: "whatsapp", messages: [{ id: `wamid.chat-${randomUUID()}` }] });
  }
  if (url === "/say") {
    const { text, id, title, media } = body as { text?: string; id?: string; title?: string; media?: string };
    if (media === "audio" || media === "image") {
      // Like WhatsApp, which sends the id of the file and not the file
      messages.push({ from: "client", text: media === "audio" ? "🎤 Voice note" : "📷 Photo" });
      await toWebhook({ type: media, [media]: { id: `chat-${media}` } });
      return void answer(res, 200, {});
    }
    messages.push({ from: "client", text: text ?? title ?? "" });
    await toWebhook(
      id
        ? { type: "interactive", interactive: { type: "button_reply", button_reply: { id, title } } }
        : { type: "text", text: { body: text } },
    );
    return void answer(res, 200, {});
  }
  if (url === "/start-over") {
    await startOver();
    return void answer(res, 200, {});
  }
  answer(res, 404, { error: "Not found" });
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>WhatsApp test</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><style>
*{box-sizing:border-box}body{margin:0;font:16px/1.4 system-ui,sans-serif;background:#d9d4cc;color:#111}
main{max-width:480px;height:100dvh;margin:auto;display:flex;flex-direction:column;background:#efeae2}
header{background:#075e54;color:#fff;padding:10px 14px;display:flex;gap:10px;align-items:center}
header b{flex:1}header button{background:none;border:1px solid #fff;color:#fff;border-radius:6px;padding:6px 10px;font:inherit;font-size:14px}
#orders{background:#fff;padding:6px 14px;font-size:14px}#orders:empty{display:none}#orders a{color:#075e54;margin-right:12px}
#chat{flex:1;overflow:auto;padding:14px}.m{max-width:85%;width:fit-content;margin:0 0 10px;padding:8px 12px;border-radius:10px;background:#fff;white-space:pre-line;overflow-wrap:anywhere}
.client{margin-left:auto;background:#d9fdd3}.m button,.m a{display:block;width:100%;margin-top:8px;padding:9px;border:1px solid #cfd8dc;border-radius:8px;background:#fff;color:#00695c;font:inherit;font-weight:600;text-align:center;text-decoration:none}
form{display:flex;gap:8px;padding:10px;background:#f0f0f0}input{flex:1;min-width:0;padding:10px;border:1px solid #bbb;border-radius:20px;font:inherit}
form button{border:0;border-radius:20px;background:#075e54;color:#fff;padding:0 14px;font:inherit}button{cursor:pointer}#error{color:#a30000;background:#fff;padding:0 14px}
</style></head><body><main>
<header><b>Delivery bot (test)</b><button id="over" type="button">Start over</button></header>
<div id="orders"></div><div id="chat" role="log"></div><div id="error" role="alert"></div>
<form><input aria-label="Message" placeholder="Write hi" autocomplete="off" maxlength="1000"><button type="button" data-media="audio" title="Send a voice note">🎤</button><button type="button" data-media="image" title="Send a photo">📷</button><button>Send</button></form></main><script>
const $=(s)=>document.querySelector(s);let shown="";
const el=(tag,text,parent)=>{const e=document.createElement(tag);e.textContent=text;parent.append(e);return e};
async function load(){let s;try{s=await(await fetch("/state")).json()}catch{return $("#error").textContent="The chat is stopped. Run npm run chat again."}
if(JSON.stringify(s)===shown)return;shown=JSON.stringify(s);
$("#orders").replaceChildren();for(const o of s.orders){const a=el("a","Order #"+o.id+": "+o.status,$("#orders"));a.href=o.url;a.target="_blank"}
$("#chat").replaceChildren();for(const m of s.messages){const d=el("div",m.text,$("#chat"));d.className="m "+m.from;d.dir="auto";
for(const b of m.buttons||[])el("button",b.title,d).onclick=()=>post("/say",b);
if(m.link){const a=el("a",m.link.title,d);a.href=m.link.url;a.target="_blank"}}
$("#chat").scrollTop=1e9}
async function post(url,body){$("#error").textContent="";try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
if(!r.ok)$("#error").textContent=(await r.json()).error}catch{$("#error").textContent="The chat is stopped. Run npm run chat again."}load()}
$("form").onsubmit=(e)=>{e.preventDefault();const text=$("input").value.trim();if(text)post("/say",{text});$("input").value=""};
for(const b of document.querySelectorAll("[data-media]"))b.onclick=()=>post("/say",{media:b.dataset.media});
$("#over").onclick=()=>confirm("Delete this test client and their orders?")&&post("/start-over",{});
load();setInterval(load,1000)</script></body></html>`;

// ---------- Start ----------

async function main(): Promise<void> {
  const { hostname } = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error("This is not a database on this computer. The chat is only for local use.");
  }
  if (await fetch(APP).then(() => true, () => false)) {
    throw new Error(`The app is already running on ${APP}. Stop it first (Ctrl+C in its terminal), then run this again.`);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      answer(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(CHAT_PORT, "localhost", resolve);
  });

  // These win over the ones in .env, for this run only
  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", process.env.CHAT_APP_MODE || "dev", "-p", String(APP_PORT)], {
    stdio: "inherit",
    env: {
      ...process.env,
      QUIET_LOGS: "1", // see next.config.ts
      APP_URL: APP,
      WHATSAPP_API_URL: `http://localhost:${CHAT_PORT}`,
      WHATSAPP_APP_SECRET: SECRET,
      WHATSAPP_ACCESS_TOKEN: "local-chat",
      WHATSAPP_PHONE_NUMBER_ID: NUMBER_ID,
    },
  });
  app.on("exit", (code) => process.exit(code ?? 0));
  process.on("exit", () => app.kill());
  process.on("SIGINT", () => {}); // Ctrl+C reaches the app too: leave when it has stopped
  console.log(`\n  Chat with the bot:  http://localhost:${CHAT_PORT}\n  Order board:        ${APP}/dispatch\n  Stop both:          Ctrl+C\n`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
