import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, mock, test, type TestContext } from "node:test";
import { prisma } from "@/lib/prisma";
import { OrderFormRoute } from "@/routes/orderForm-route";
import { RiderOrderRoute } from "@/routes/riderOrder-route";
import { WhatsappRoute } from "@/routes/whatsapp-route";
import { WaMessageRepository } from "@/repository/waMessage-repository";
import { ConversationService } from "@/services/conversation-service";
import { InboxService } from "@/services/inbox-service";
import { OrderService } from "@/services/order-service";
import { WhatsappService } from "@/services/whatsapp-service";
import type { StaffActor } from "@/types/actor-types";
import { submitOrderForm } from "@/types/orderForm-type";
import { requireLocalDatabase } from "./local-database";

// The bot, tested without Meta: each message is the JSON WhatsApp sends to our webhook, signed with a test secret,
// and goes through the real HTTP handler. Nothing leaves this computer: a fake Meta gets what the bot answers.
// To read the conversation of the full order:  npx tsx --test src/tests/whatsapp-order.test.ts

const CLIENT_PHONE = "96100000303"; // no Lebanese number starts with 00 after 961
const RIDER_PHONE = "96100000404";
const SECRET = "test-app-secret";
const OUR_NUMBER = "96100000000";

const staff: StaffActor = {
  type: "USER",
  userId: "test-whatsapp-order",
  name: "Test Staff",
  role: "DISPATCHER",
  businessId: null,
  sessionId: "test-whatsapp-order",
  impersonatedBy: null,
};

// ---------- The fake Meta ----------

type Sent = {
  to: string;
  type: string;
  text?: { body: string };
  interactive?: {
    type: string;
    body: { text: string };
    action: {
      buttons?: { reply: { id: string; title: string } }[];
      parameters?: { display_text: string; url: string };
    };
  };
};
let sent: Sent[] = []; // what the client would see on their phone, oldest first
let metaIsDown = false;
let counter = 0;
const unique = () => `${process.pid}-${Date.now()}-${++counter}`;

async function fakeMeta(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  assert.match(String(url), /^https:\/\/graph\.facebook\.com\/v[\d.]+\/test-number-id\/messages$/);
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
  if (metaIsDown) return Response.json({ error: { message: "Service unavailable", code: 2 } }, { status: 503 });
  const message = JSON.parse(String(init?.body)) as Sent;
  // Meta refuses a message that breaks these limits
  const buttons = message.interactive?.action.buttons ?? [];
  assert.ok(buttons.length <= 3);
  for (const { reply } of buttons) assert.ok(reply.title.length <= 20 && reply.id.length <= 256, reply.title);
  assert.ok((message.interactive?.action.parameters?.display_text.length ?? 0) <= 20);
  sent.push(message);
  return Response.json({ messaging_product: "whatsapp", messages: [{ id: `wamid.test-out-${unique()}` }] });
}

const textOf = (message: Sent) => message.text?.body ?? message.interactive?.body.text ?? "";

// The answer to the last message: exactly one, to our client
function answer(): Sent {
  assert.equal(sent.length, 1, "the bot sent one message");
  assert.equal(sent[0].to, CLIENT_PHONE);
  return sent[0];
}

function buttonId(message: Sent, title: string): string {
  const button = message.interactive?.action.buttons?.find((b) => b.reply.title === title);
  assert.ok(button, `the message has a "${title}" button`);
  return button.reply.id;
}

// ---------- What WhatsApp sends us ----------

const envelope = (value: object) => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: "100000000000000",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: OUR_NUMBER, phone_number_id: "test-number-id" },
            ...value,
          },
        },
      ],
    },
  ],
});

const inbound = (content: object) =>
  envelope({
    contacts: [{ profile: { name: "Rana" }, wa_id: CLIENT_PHONE }],
    messages: [
      { from: CLIENT_PHONE, id: `wamid.test-in-${unique()}`, timestamp: String(Math.floor(Date.now() / 1000)), ...content },
    ],
  });

const text = (body: string) => inbound({ type: "text", text: { body } });
const tap = (id: string, title: string) =>
  inbound({ type: "interactive", interactive: { type: "button_reply", button_reply: { id, title } } });

// Posts it to the webhook, and waits for the bot to handle it. The answers of the message before are forgotten first.
async function post(payload: object, secret = SECRET): Promise<Response> {
  sent = [];
  const body = JSON.stringify(payload);
  const signature = createHmac("sha256", secret).update(body, "utf8").digest("hex");
  const res = await WhatsappRoute.receive(
    new Request("http://localhost/api/whatsapp/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hub-Signature-256": `sha256=${signature}` },
      body,
    }),
  );
  await InboxService.idle();
  return res;
}

async function says(payload: object): Promise<void> {
  assert.equal((await post(payload)).status, 200);
}

const saved = () => prisma.waMessage.count({ where: { waId: CLIENT_PHONE } });

// ---------- Steps ----------

const places = {
  pickup: { lat: 33.8959, lng: 35.4786, building: "Test building" },
  dropoff: { lat: 33.9808, lng: 35.6178, landmark: "Near the old souk" }, // Jounieh
};

// Opens the link the bot sent and submits the form. Returns the order's id.
async function fillForm(message: Sent, details: object): Promise<number> {
  const url = message.interactive?.action.parameters?.url ?? "";
  assert.match(url, /\/o\/[\w-]+$/);
  const token = url.split("/o/")[1];
  const params = { params: Promise.resolve({ token }) };
  assert.equal((await OrderFormRoute.getByToken(new Request(url), params)).status, 200);

  // The link is a secret: our log of messages must not have it
  const rows = await prisma.waMessage.findMany({ where: { waId: CLIENT_PHONE }, select: { payload: true } });
  assert.ok(!JSON.stringify(rows).includes(token), "the link's token is not saved");

  sent = [];
  const res = await OrderFormRoute.submit(
    new Request(url, { method: "POST", body: JSON.stringify({ ...places, ...details }) }),
    params,
  );
  const quote = await res.json();
  assert.equal(res.status, 201, JSON.stringify(quote));
  assert.equal(quote.quoteSent, true);
  return quote.orderId;
}

async function seenNow(id: number) {
  const { status, riderId, priceUsd } = await OrderService.getById({ id });
  return { status, riderId, priceUsd };
}

// Our staff set the fee, and the client gets it. Returns the message.
async function setPrice(id: number, priceUsd: string): Promise<Sent> {
  sent = [];
  const { clientTold } = await OrderService.setPrice({ id }, { priceUsd, seen: await seenNow(id) }, staff);
  assert.equal(clientTold, true);
  return answer();
}

// A Buy & bring order with its fee, waiting for the client's answer
async function quoted(): Promise<{ id: number; message: Sent }> {
  await says(tap("buy_bring", "Buy & bring"));
  const id = await fillForm(answer(), { items: "2 boxes of Panadol" });
  return { id, message: await setPrice(id, "5") };
}

const statusOf = async (id: number) => (await OrderService.getById({ id })).status;

// ---------- Setup ----------

const ENV = {
  WHATSAPP_APP_SECRET: SECRET,
  WHATSAPP_ACCESS_TOKEN: "test-token",
  WHATSAPP_PHONE_NUMBER_ID: "test-number-id",
  APP_URL: "http://localhost:3000",
};
let riderId = 0;
let safeToClean = false;
let dir = ""; // the rider's photos

async function removeMessagesAndClient(): Promise<void> {
  const where = { client: { waId: CLIENT_PHONE } };
  const ids = (await prisma.order.findMany({ where, select: { id: true } })).map((o) => o.id);
  await prisma.deliveryProof.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.waMessage.deleteMany({ where: { waId: CLIENT_PHONE } });
  await prisma.order.deleteMany({ where });
  await prisma.client.deleteMany({ where: { waId: CLIENT_PHONE } }); // with their conversation and forms
}

async function removeTestData(): Promise<void> {
  await removeMessagesAndClient();
  await prisma.rider.deleteMany({ where: { phone: RIDER_PHONE } });
  await prisma.user.deleteMany({ where: { id: staff.userId } });
}

before(async () => {
  requireLocalDatabase();
  safeToClean = true;
  Object.assign(process.env, ENV);
  dir = mkdtempSync(path.join(tmpdir(), "proofs-"));
  process.env.PROOF_DIR = dir;
  mock.method(globalThis, "fetch", fakeMeta);

  await removeTestData(); // left by a run that was stopped halfway
  await prisma.user.create({
    data: { id: staff.userId, name: staff.name, email: "whatsapp-order@test.invalid", role: "DISPATCHER" },
  });
  riderId = (await prisma.rider.create({ data: { phone: RIDER_PHONE, name: "Test Rider" } })).id;
});

// Every test starts with a number that never wrote to us
beforeEach(async () => {
  await removeMessagesAndClient();
  sent = [];
  metaIsDown = false;
});

after(async () => {
  try {
    if (safeToClean) await removeTestData();
    if (dir) rmSync(dir, { recursive: true, force: true });
  } finally {
    mock.restoreAll();
    await prisma.$disconnect();
  }
});

// The server logs these errors, which are expected in the test
const quiet = (t: TestContext) => t.mock.method(console, "error", () => {});

// ---------- Tests ----------

for (const [service, title, details] of [
  ["send_package", "Send a package", { size: "S" }],
  ["buy_bring", "Buy & bring", { items: "2 boxes of Panadol" }],
] as const) {
  test(`one full order from "hi" to delivered: ${title}`, async (t) => {
    const show = (who: string, words: string) => t.diagnostic(`${who}: ${words.replace(/\s*\n\s*/g, " | ")}`);
    const bot = () => {
      const message = answer();
      const { buttons, parameters } = message.interactive?.action ?? {};
      const titles = buttons?.map((b) => b.reply.title) ?? (parameters ? [parameters.display_text] : []);
      show("Bot   ", `${textOf(message)} ${titles.map((words) => `[${words}]`).join(" ")}`);
      return message;
    };

    show("Client", "hi");
    await says(text("hi"));
    const menu = bot();
    assert.match(textOf(menu), /^Hi Rana/);
    assert.equal(buttonId(menu, title), service);

    show("Client", `taps [${title}]`);
    await says(tap(buttonId(menu, title), title));
    const id = await fillForm(bot(), details);
    show("Client", "fills in the form");
    let quote = bot();

    // Buy & bring always waits for our staff. A package too, when its trip has no price in this database.
    if ((await OrderService.getById({ id })).priceUsd === null) {
      assert.match(textOf(quote), /will send you the price/);
      show("Staff ", "set the fee to $7");
      quote = await setPrice(id, "7");
      bot();
    }
    assert.match(textOf(quote), /Delivery fee: \$\d+\.\d\d/);
    assert.equal(await statusOf(id), "quote");

    show("Client", "taps [Confirm]");
    await says(tap(buttonId(quote, "Confirm"), "Confirm"));
    assert.match(textOf(bot()), /is confirmed/);
    assert.equal(await statusOf(id), "new");

    show("Staff ", "give the order to the rider");
    sent = [];
    const { riderLink, clientTold } = await OrderService.changeStatus(
      { id },
      { status: "assigned", riderId, seen: await seenNow(id) },
      staff,
    );
    assert.equal(clientTold, true);
    assert.match(textOf(bot()), /Test Rider will deliver/);
    const params = { params: Promise.resolve({ token: riderLink!.url.split("/r/")[1] }) };
    const step = (body: BodyInit) =>
      RiderOrderRoute.changeStatus(new Request("http://localhost/", { method: "POST", body }), params);
    sent = [];
    assert.equal((await step(JSON.stringify({ status: "picked_up" }))).status, 200);
    show("Rider ", "picked it up");
    assert.match(textOf(bot()), /on its way/);

    const form = new FormData();
    const { lat, lng } = places.dropoff;
    form.set("step", JSON.stringify({ status: "delivered", location: { lat, lng, accuracyM: 10 } }));
    form.set("photo", new Blob([new Uint8Array(readFileSync("src/scripts/demo-photo.jpg"))]), "proof.jpg");
    sent = [];
    assert.equal((await step(form)).status, 200);
    show("Rider ", "delivered, with the photo and the location");
    assert.match(textOf(bot()), /is delivered/);

    const order = await OrderService.getById({ id });
    assert.equal(order.status, "delivered");
    assert.equal(order.proof?.hasPhoto, true);
    assert.equal(order.client?.waId, CLIENT_PHONE);
    const history = order.events.filter((e) => e.type !== "priced").map((e) => `${e.toStatus} by ${e.actorType}`);
    assert.deepEqual(history, [
      "quote by CUSTOMER",
      "new by CUSTOMER",
      "assigned by USER",
      "picked_up by RIDER",
      "delivered by RIDER",
    ]);

    await says(text("thanks"));
    buttonId(answer(), title); // the client can order again
  });
}

test("a client who can't use the map writes the address, and our staff set the fee", async () => {
  await says(tap("send_package", "Send a package"));
  const pickup = { details: "Hamra, Bliss street, facing the AUB main gate" };
  const id = await fillForm(answer(), { size: "S", pickup });
  assert.match(textOf(answer()), /will send you the price/);

  const order = await OrderService.getById({ id });
  assert.equal(order.priceUsd, null);
  assert.equal(order.pickup.lat, null);
  assert.equal(order.pickup.zone, null);
  assert.equal(order.pickup.details, pickup.details);
  assert.match(textOf(await setPrice(id, "4")), /: Hamra, Bliss street, facing the AUB main gate → Jounieh\n/);
});

test("the fee shown on the form is the one the client gets, and asking saves nothing", async () => {
  const askPrice = async (message: Sent, body: object) => {
    const token = message.interactive!.action.parameters!.url.split("/o/")[1];
    const req = new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) });
    return OrderFormRoute.price(req, { params: Promise.resolve({ token }) });
  };
  const hamra = { lat: 33.8959, lng: 35.4786 };
  const jounieh = { lat: 33.9808, lng: 35.6178 };
  const achrafieh = { lat: 33.8869, lng: 35.5203 };

  await says(tap("send_package", "Send a package"));
  const link = answer();
  assert.equal((await askPrice(link, { pickup: hamra })).status, 400);
  assert.deepEqual(await (await askPrice(link, { pickup: hamra, dropoff: jounieh })).json(), { priceUsd: null });
  const res = await askPrice(link, { pickup: hamra, dropoff: achrafieh });
  assert.equal(res.headers.get("cache-control"), "no-store");
  const shown = (await res.json()).priceUsd;
  assert.equal(await prisma.order.count({ where: { client: { waId: CLIENT_PHONE } } }), 0);

  const id = await fillForm(link, { size: "S", pickup: hamra, dropoff: achrafieh });
  assert.equal((await OrderService.getById({ id })).priceUsd, shown);
  assert.equal((await askPrice(link, { pickup: hamra, dropoff: achrafieh })).status, 410, "the link is used");

  await says(tap("buy_bring", "Buy & bring"));
  const errand = await askPrice(answer(), { pickup: hamra, dropoff: achrafieh });
  assert.deepEqual(await errand.json(), { priceUsd: null });
});

test("a long written address is cut in the price message", async () => {
  await says(tap("send_package", "Send a package"));
  const id = await fillForm(answer(), { size: "S", pickup: { details: `Hamra,\n${"x".repeat(200)}` } });
  assert.match(textOf(await setPrice(id, "4")), /: Hamra, x{53}… → Jounieh\n/);
});

test("a place needs a whole point or an address", () => {
  const ok = (pickup: object) => submitOrderForm.package.safeParse({ ...places, size: "S", pickup }).success;
  assert.equal(ok({ details: "Hamra" }), true);
  assert.equal(ok({ lat: 33.9, lng: 35.5 }), true);
  assert.equal(ok({}), false);
  assert.equal(ok({ building: "Bliss Center" }), false);
  assert.equal(ok({ details: "  " }), false);
  assert.equal(ok({ lat: 33.9, details: "Hamra" }), false);
});

const savedLanguage = async () =>
  (await prisma.client.findUniqueOrThrow({ where: { waId: CLIENT_PHONE }, select: { language: true } })).language;

test("the client is answered in the language they write in, up to the delivery", async () => {
  await says(text("مرحبا"));
  assert.match(textOf(answer()), /^مرحباً/);
  assert.equal(await savedLanguage(), "ar");

  await says(tap(buttonId(answer(), "شراء وتوصيل"), "شراء وتوصيل"));
  const link = answer();
  const id = await fillForm(link, { items: "2 boxes of Panadol" });
  const form = await prisma.orderForm.findFirstOrThrow({ where: { client: { waId: CLIENT_PHONE } } });
  assert.equal(form.language, "ar", "the order page is in Arabic too");
  assert.match(textOf(answer()), /وصلنا طلبك/);

  const quote = await setPrice(id, "5");
  assert.match(textOf(quote), /رسم التوصيل/);
  await says(tap(buttonId(quote, "تأكيد"), "تأكيد"));
  assert.match(textOf(answer()), /تم تأكيد الطلب/);
  sent = [];
  await move(id, { status: "assigned", riderId });
  assert.match(textOf(answer()), /سيوصله لك/);
});

test("a new language is followed, and a word that does not tell keeps the old one", async () => {
  await says(text("bonjour"));
  assert.match(textOf(answer()), /^Bonjour/);
  await says(text("ok"));
  assert.match(textOf(answer()), /^Bonjour/);
  await says(text("hello"));
  assert.match(textOf(answer()), /^Hi/);
  assert.equal(await savedLanguage(), "en");
});

// A confirmed order, as our staff see it on the board
async function confirmed(): Promise<number> {
  const { id, message } = await quoted();
  await says(tap(buttonId(message, "Confirm"), "Confirm"));
  sent = [];
  return id;
}
const move = async (id: number, body: object) =>
  OrderService.changeStatus({ id }, { ...body, seen: await seenNow(id) }, staff);

test("a failed order says sorry, without the rider's own words", async () => {
  const id = await confirmed();
  await move(id, { status: "assigned", riderId });
  await move(id, { status: "picked_up" });
  sent = [];
  const { clientTold } = await move(id, { status: "failed", failReason: "client was rude", noProofReason: "phone died" });
  assert.equal(clientTold, true);
  assert.match(textOf(answer()), /couldn't deliver/);
  assert.doesNotMatch(textOf(answer()), /rude/);
  buttonId(answer(), "Talk to us");
});

test("a new link for the same rider is not told to the client again", async () => {
  const id = await confirmed();
  await move(id, { status: "assigned", riderId });
  sent = [];
  assert.equal((await move(id, { status: "assigned", riderId })).clientTold, null);
  assert.equal(sent.length, 0);
});

test("when WhatsApp is down the order still moves, and our staff are told to call", async (t) => {
  quiet(t);
  const id = await confirmed();
  metaIsDown = true;
  assert.equal((await move(id, { status: "assigned", riderId })).clientTold, false);
  assert.equal(await statusOf(id), "assigned");
});

test("a message that Meta did not sign is refused, and nothing is saved", async () => {
  assert.equal((await post(text("hi"), "another secret")).status, 401);
  const unsigned = new Request("http://localhost/", { method: "POST", body: JSON.stringify(text("hi")) });
  assert.equal((await WhatsappRoute.receive(unsigned)).status, 401);
  assert.equal(sent.length, 0);
  assert.equal(await saved(), 0);
});

test("the same message sent twice by Meta is answered once", async () => {
  const hi = text("hi");
  await says(hi);
  answer();
  await says(hi);
  assert.equal(sent.length, 0);
  assert.equal(await saved(), 2, "the message and its answer");
});

// The wait before the next try is over
async function tryAgain(): Promise<void> {
  const where = { waId: CLIENT_PHONE, direction: "in", processedAt: null };
  await prisma.waMessage.updateMany({ where, data: { nextAttemptAt: new Date(0) } });
  assert.ok((await WaMessageRepository.findDueClients(new Date(0))).includes(CLIENT_PHONE));
  InboxService.wake([CLIENT_PHONE]);
  await InboxService.idle();
}
const open = () => prisma.waMessage.count({ where: { waId: CLIENT_PHONE, direction: "in", processedAt: null } });

test("when our answer can't be sent, we try again later, in order and only once", async (t) => {
  quiet(t);
  const hi = text("hi");
  metaIsDown = true;
  assert.equal((await post(hi)).status, 200, "it is saved, so Meta has nothing to send again");
  await says(text("bonjour")); // waits behind the first one
  assert.equal(await open(), 2);

  metaIsDown = false;
  await says(hi); // Meta sends it again anyway: it is not time yet
  assert.equal(sent.length, 0);

  await tryAgain();
  assert.deepEqual(sent.map((m) => textOf(m).split(" ")[0]), ["Hi", "Bonjour"]);
  assert.equal(await open(), 0);
  await says(hi);
  assert.equal(sent.length, 0);
});

test("a message that fails every time goes to our staff, and the next one is not stuck", async (t) => {
  quiet(t);
  metaIsDown = true;
  await says(text("hi"));
  for (let tries = 1; tries < 5; tries++) {
    assert.equal(await open(), 1, `after try ${tries}`);
    await tryAgain();
  }
  assert.equal(await open(), 0);
  const { data } = await ConversationService.listWaiting();
  assert.equal(data.find((c) => c.waId === CLIENT_PHONE)?.answered, false);
  const row = await prisma.waMessage.findFirstOrThrow({ where: { waId: CLIENT_PHONE, direction: "in" } });
  assert.match(row.lastError ?? "", /send failed/);
});

test("two workers at the same moment answer a message once", async () => {
  await WhatsappService.saveWebhook(text("hi"));
  InboxService.wake([CLIENT_PHONE]);
  InboxService.wake([CLIENT_PHONE]);
  await InboxService.idle();
  answer();
});

test("a message a stopped server left behind is found again", async () => {
  await WhatsappService.saveWebhook(text("hi"));
  const due = async (savedBefore: Date) => (await WaMessageRepository.findDueClients(savedBefore)).includes(CLIENT_PHONE);
  assert.equal(await due(new Date(0)), false, "fresh: the webhook is handling it");
  assert.equal(await due(new Date(Date.now() + 60_000)), true);
  // Claimed by a server that then stopped: free again only when the lease is over
  assert.ok(await WaMessageRepository.claimNext(CLIENT_PHONE, new Date(Date.now() + 60_000)));
  assert.equal(await due(new Date(Date.now() + 60_000)), false);
  await tryAgain();
  answer();
});

test("a location gets the menu, a reaction and a delivery receipt get nothing", async () => {
  for (const content of [
    { type: "location", location: { latitude: 33.89, longitude: 35.48 } },
  ]) {
    await says(inbound(content));
    buttonId(answer(), "Send a package");
  }
  await says(inbound({ type: "reaction", reaction: { message_id: "wamid.x", emoji: "👍" } }));
  assert.equal(sent.length, 0);

  const status = { id: "wamid.x", status: "delivered", timestamp: "1", recipient_id: CLIENT_PHONE };
  await says(envelope({ statuses: [status] }));
  assert.equal(sent.length, 0);
});

test("Confirm counts only for the price the client saw", async () => {
  const { id, message: old } = await quoted();
  await setPrice(id, "8");

  await says(tap(buttonId(old, "Confirm"), "Confirm"));
  const again = answer();
  assert.match(textOf(again), /price has changed[\s\S]*\$8\.00/);
  assert.equal(await statusOf(id), "quote");

  await says(tap(buttonId(again, "Confirm"), "Confirm"));
  assert.equal(await statusOf(id), "new");

  // Tapping an old button after that changes nothing
  await says(tap(buttonId(old, "No, thanks"), "No, thanks"));
  assert.match(textOf(answer()), /already confirmed/);
  assert.equal(await statusOf(id), "new");
});

test('"No, thanks" cancels the order', async () => {
  const { id, message } = await quoted();
  await says(tap(buttonId(message, "No, thanks"), "No, thanks"));
  assert.match(textOf(answer()), /is cancelled/);
  const order = await OrderService.getById({ id });
  assert.equal(order.status, "cancelled");
  assert.equal(order.cancelReason, "client_declined");
});

test("a client can't confirm the order of someone else", async () => {
  const other = await prisma.order.findFirst({
    where: { status: "quote", priceUsd: { not: null }, client: { waId: { not: CLIENT_PHONE } } },
    select: { id: true, priceUsd: true },
  });
  const id = other?.id ?? 999_999_999; // without another quote in the database: an order that does not exist
  await says(tap(`confirm_order:${id}:${other?.priceUsd?.toFixed(2) ?? "3.00"}`, "Confirm"));
  buttonId(answer(), "Send a package"); // only the menu
  if (other) assert.equal(await statusOf(id), "quote");
});

test('after "Talk to us" the bot is silent, but Confirm still counts', async () => {
  const { id, message } = await quoted();
  await says(tap("talk_to_us", "Talk to us"));
  assert.match(textOf(answer()), /our team will reply/);
  await says(text("hello?"));
  assert.equal(sent.length, 0);

  await says(tap(buttonId(message, "Confirm"), "Confirm"));
  assert.match(textOf(answer()), /is confirmed/);
  assert.equal(await statusOf(id), "new");
});
