import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { prisma } from "@/lib/prisma";
import { ConversationRoute } from "@/routes/conversation-route";
import { ConversationService } from "@/services/conversation-service";
import { InboxService } from "@/services/inbox-service";
import { OrderService } from "@/services/order-service";
import { WhatsappService } from "@/services/whatsapp-service";
import type { StaffActor } from "@/types/actor-types";
import { fakeWhatsapp } from "./fake-whatsapp";
import { requireLocalDatabase } from "./local-database";

// What our staff do when the bot can't: hear a voice note, answer the client, give them back to the bot,
// and try a failed order again. Goes through the real services and the database on this computer:  npm test

const CLIENT_PHONE = "96100000305"; // no Lebanese number starts with 00 after 961, so they belong to nobody
const RIDER_PHONE = "96100000405";

const staff: StaffActor = {
  type: "USER",
  userId: "test-staff-help",
  name: "Test Staff",
  role: "DISPATCHER",
  businessId: null,
  sessionId: "test-staff-help",
  impersonatedBy: null,
};

let riderId = 0;
let safeToClean = false;

async function removeClient(): Promise<void> {
  const client = { waId: CLIENT_PHONE };
  await prisma.waMessage.deleteMany({ where: client });
  await prisma.order.deleteMany({ where: { client } });
  await prisma.client.deleteMany({ where: client });
}

async function removeTestData(): Promise<void> {
  await removeClient();
  await prisma.rider.deleteMany({ where: { phone: RIDER_PHONE } });
  await prisma.user.deleteMany({ where: { id: staff.userId } });
}

before(async () => {
  requireLocalDatabase();
  safeToClean = true;
  process.env.APP_URL ||= "http://localhost:3000";
  fakeWhatsapp();
  await removeTestData();
  await prisma.user.create({
    data: { id: staff.userId, name: staff.name, email: "staff-help@test.invalid", role: "DISPATCHER" },
  });
  riderId = (await prisma.rider.create({ data: { phone: RIDER_PHONE, name: "Test Rider" } })).id;
});
beforeEach(removeClient);
after(async () => {
  if (safeToClean) await removeTestData();
  await prisma.$disconnect();
});

// ---------- Messages ----------

async function sends(content: object): Promise<void> {
  const waIds = await WhatsappService.saveWebhook({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              contacts: [{ profile: { name: "Rana" }, wa_id: CLIENT_PHONE }],
              messages: [{ from: CLIENT_PHONE, id: `wamid.test-${randomUUID()}`, ...content }],
            },
          },
        ],
      },
    ],
  });
  InboxService.wake(waIds);
  await InboxService.idle();
}
const voiceNote = { type: "audio", audio: { id: "1" } };
const words = (body: string) => ({ type: "text", text: { body } });

const answers = () => prisma.waMessage.count({ where: { waId: CLIENT_PHONE, direction: "out" } });
const waiting = async () => (await ConversationService.listWaiting()).data.find((c) => c.waId === CLIENT_PHONE);

for (const type of ["audio", "image", "video", "document"]) {
  test(`${type}: our staff get it, and the bot answers once, then stays silent`, async () => {
    await sends({ type, [type]: { id: "1" } });
    assert.equal(await answers(), 1);
    const message = (await waiting())!.messages[0];
    assert.deepEqual([message.type, message.hasFile], [type, true]);
    await sends(words("hello?"));
    assert.equal(await answers(), 1);
  });
}

test("the list shows the client's last words, and only clients who wait", async () => {
  await sends(words("hi"));
  assert.equal(await waiting(), undefined);
  await sends({ type: "interactive", interactive: { button_reply: { id: "talk_to_us", title: "Talk to us" } } });
  await sends(words("where is my order?"));
  await sends({ type: "image", image: { id: "1", caption: "this one" } });
  const client = await waiting();
  assert.equal(client?.name, "Rana");
  assert.deepEqual(client?.messages.filter((m) => m.from === "client").map((m) => m.text), [
    "hi",
    "Talk to us",
    "where is my order?",
    "this one",
  ]);
  assert.equal(client?.messages.some((m) => m.from === "bot"), true);
  assert.equal(client?.answered, false);
});

test("back to bot: the bot answers again, but not when the client wrote meanwhile", async () => {
  await sends(voiceNote);
  const seen = (await waiting())!;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await sends(words("are you there?"));
  const back = (client: typeof seen) =>
    ConversationService.backToBot({ clientId: String(client.clientId) }, { seen: { lastInboundAt: client.lastInboundAt } });

  await assert.rejects(back(seen), { code: "CONVERSATION_CHANGED" });
  const now = (await waiting())!;
  await back(now);
  assert.equal(await waiting(), undefined);
  await assert.rejects(back(now), { code: "CONVERSATION_CHANGED" }, "a colleague already did it");

  const before = await answers();
  await sends(words("hi"));
  assert.equal(await answers(), before + 1);
});

test("nobody reads the messages without signing in", async () => {
  const req = new Request("http://localhost/api/conversations");
  assert.equal((await ConversationRoute.listWaiting(req)).status, 401);
  const params = { params: Promise.resolve({ clientId: "1" }) };
  assert.equal((await ConversationRoute.backToBot(new Request(req, { method: "POST" }), params)).status, 401);
  assert.equal((await ConversationRoute.reply(new Request(req, { method: "POST" }), params)).status, 401);
  const media = { params: Promise.resolve({ clientId: "1", messageId: "1" }) };
  assert.equal((await ConversationRoute.media(req, media)).status, 401);
});

const replyTo = (clientId: number, text: string) => ConversationService.reply({ clientId }, { text }, staff);

test("our staff answer: the client gets it, the list says who wrote it, and the bot stays silent", async (t) => {
  await sends(voiceNote);
  const { clientId } = (await waiting())!;
  await assert.rejects(replyTo(clientId, "   "));

  const meta = t.mock.method(globalThis, "fetch", async () => Response.json({ messages: [{ id: `wamid.${randomUUID()}` }] }));
  await replyTo(clientId, "Your rider is 5 minutes away");
  const sent = JSON.parse(String((meta.mock.calls[0].arguments as unknown as [string, RequestInit])[1].body));
  assert.equal(sent.to, CLIENT_PHONE);
  assert.deepEqual(sent.text, { body: "Your rider is 5 minutes away" });
  assert.equal(JSON.stringify(sent).includes(staff.name), false, "the client does not get our staff's name");

  const client = (await waiting())!;
  const last = client.messages.at(-1)!;
  assert.deepEqual([last.from, last.staffName, last.text], ["staff", staff.name, "Your rider is 5 minutes away"]);
  assert.equal(client.answered, true);

  await sends(words("thanks"));
  assert.equal(meta.mock.callCount(), 1, "the bot said nothing");
  assert.equal((await waiting())!.answered, false);
});

test("an answer that can't be sent is refused, and stays in the list as not sent", async (t) => {
  t.mock.method(console, "error", () => {});
  await sends(voiceNote);
  const { clientId } = (await waiting())!;
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: {} }, { status: 500 }));
  await assert.rejects(replyTo(clientId, "hello"), { code: "SEND_FAILED" });
  const client = (await waiting())!;
  assert.equal(client.messages.at(-1)!.failed, true);
  assert.equal(client.answered, false);
});

test("no answer after 24 hours, or to a client who is back with the bot", async () => {
  await sends(voiceNote);
  const { clientId } = (await waiting())!;
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  await prisma.conversation.update({ where: { clientId }, data: { lastInboundAt: old } });
  await assert.rejects(replyTo(clientId, "hello"), { code: "WINDOW_CLOSED" });
  await ConversationService.backToBot({ clientId }, { seen: { lastInboundAt: old } });
  await assert.rejects(replyTo(clientId, "hello"), { code: "CONVERSATION_CHANGED" });
});

test("a file comes from WhatsApp with our token, and only from this client's messages", async (t) => {
  await sends(voiceNote);
  const { clientId, messages } = (await waiting())!;
  const messageId = messages[0].id;
  const calls: string[] = [];
  let address = "https://files.example/voice";
  t.mock.method(globalThis, "fetch", async (url: string | URL, init?: RequestInit) => {
    calls.push(String(url));
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
    return String(url).startsWith("https://graph.facebook.com/")
      ? Response.json({ url: address, mime_type: "audio/ogg; codecs=opus" })
      : new Response("sound");
  });

  const { file, mimeType } = await ConversationService.getMedia({ clientId, messageId });
  assert.equal(await file.text(), "sound");
  assert.equal(mimeType, "audio/ogg; codecs=opus");
  assert.match(calls[0], /\/1$/);

  calls.length = 0;
  await assert.rejects(ConversationService.getMedia({ clientId: clientId + 1_000_000, messageId }), { status: 404 });
  await assert.rejects(ConversationService.getMedia({ clientId, messageId: messages[1].id }), { status: 404 });
  assert.equal(calls.length, 0);

  address = "http://files.example/voice";
  await assert.rejects(ConversationService.getMedia({ clientId, messageId }), /don't trust/);
  assert.equal(calls.length, 1, "our token is not sent there");
});

test("a file WhatsApp deleted is a 410", async (t) => {
  await sends(voiceNote);
  const { clientId, messages } = (await waiting())!;
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: {} }, { status: 400 }));
  await assert.rejects(ConversationService.getMedia({ clientId, messageId: messages[0].id }), { status: 410 });
});

// ---------- Retry ----------

async function seenNow(id: number) {
  const { status, riderId, priceUsd } = await OrderService.getById({ id });
  return { status, riderId, priceUsd };
}
const move = async (id: number, body: object) =>
  OrderService.changeStatus({ id }, { ...body, seen: await seenNow(id) }, staff);
const retry = async (id: number, priceUsd: string) =>
  OrderService.retry({ id }, { priceUsd, seen: await seenNow(id) }, staff);

async function pickedUpOrder(): Promise<number> {
  const client = await prisma.client.create({ data: { waId: CLIENT_PHONE, name: "Rana", language: "en" } });
  const { id } = await OrderService.create(
    {
      clientId: client.id,
      service: "package",
      size: "M",
      items: "Shoes",
      notes: "Call first",
      recipientName: "Karim",
      codUsd: "20",
      codLbp: 900000,
      priceUsd: "5",
      pickup: { lat: 33.8959, lng: 35.4786, building: "Bliss Center" },
      dropoff: { lat: 33.8869, lng: 35.5203, details: "Next to the pharmacy" },
    },
    staff,
  );
  await move(id, { status: "assigned", riderId });
  await move(id, { status: "picked_up" });
  return id;
}
const fail = (id: number) => move(id, { status: "failed", failReason: "nobody answered", noProofReason: "phone died" });

test("a failed order is tried again once, with the same details and the fee our staff chose", async () => {
  const id = await pickedUpOrder();
  await assert.rejects(retry(id, "3"), /Only a failed order/);
  await fail(id);

  const { order, clientTold } = await retry(id, "3");
  assert.equal(clientTold, true);
  assert.equal(order.status, "new");
  assert.equal(order.priceUsd, "3.00");
  assert.equal(order.retryOfOrderId, id);
  assert.equal(order.riderId, null);
  assert.equal(order.failReason, null);

  const failed = await OrderService.getById({ id });
  assert.equal(failed.status, "failed");
  assert.equal(failed.priceUsd, "5.00");
  assert.equal(failed.retriedAsOrderId, order.id);
  for (const field of ["clientId", "service", "size", "items", "notes", "recipientName", "codUsd", "codLbp", "pickup", "dropoff"] as const) {
    assert.deepEqual(order[field], failed[field], field);
  }
  await assert.rejects(retry(id, "3"), { code: "ALREADY_RETRIED" });
});

test("two taps at the same moment make one order", async () => {
  const id = await pickedUpOrder();
  await fail(id);
  const results = await Promise.allSettled([retry(id, "5"), retry(id, "5")]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await prisma.order.count({ where: { retryOfOrderId: id } }), 1);
});

test("no second try for a client who may not order", async () => {
  const id = await pickedUpOrder();
  await fail(id);
  await prisma.client.updateMany({ where: { waId: CLIENT_PHONE }, data: { status: "blocked" } });
  await assert.rejects(retry(id, "5"), /blocked/);
});
