import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { prisma } from "@/lib/prisma";
import { RiderOrderRoute } from "@/routes/riderOrder-route";
import { ClientService } from "@/services/client-service";
import { OrderService } from "@/services/order-service";
import { ProofService } from "@/services/proof-service";
import type { StaffActor } from "@/types/actor-types";
import { fakeWhatsapp } from "./fake-whatsapp";
import { requireLocalDatabase } from "./local-database";

// A rider can't finish an order without a photo and the location, and our staff can't without saying why.
// The rider's steps go through the real HTTP handler, as the page sends them:  npm test

const CLIENT_PHONE = "96100000302";
const RIDER_PHONE = "96100000403";
const photo = new Uint8Array(readFileSync("src/scripts/demo-photo.jpg"));
const dropoff = { lat: 33.8869, lng: 35.5203 };
const location = { lat: 33.8879, lng: 35.5203, accuracyM: 10, deviceTime: "2026-12-30T10:00:00.000Z" }; // 111 m north

const staff: StaffActor = {
  type: "USER",
  userId: "test-delivery-proof",
  name: "Test Staff",
  role: "DISPATCHER",
  businessId: null,
  sessionId: "test-delivery-proof",
  impersonatedBy: null,
};

let clientId = 0;
let riderId = 0;
let id = 0; // the order of the test
let token = "";
let safeToClean = false;
let dir = ""; // the photos of the tests, away from the real ones

async function removeTestData(): Promise<void> {
  await prisma.waMessage.deleteMany({ where: { waId: CLIENT_PHONE } });
  const where = { rider: { phone: RIDER_PHONE } };
  const ids = (await prisma.order.findMany({ where, select: { id: true } })).map((o) => o.id);
  await prisma.deliveryProof.deleteMany({ where: { orderId: { in: ids } } });
  await prisma.order.deleteMany({ where });
  // An erased client has no phone number any more, but keeps the id
  await prisma.client.deleteMany({ where: { OR: [{ waId: CLIENT_PHONE }, { id: clientId }] } });
  await prisma.rider.deleteMany({ where: { phone: RIDER_PHONE } });
  await prisma.user.deleteMany({ where: { id: staff.userId } });
}

// The body is made whole first, as it arrives from a phone: a FormData given to Request writes itself bit by bit
async function send(content: BodyInit): Promise<Response> {
  const whole = new Response(content);
  const headers = { "Content-Type": whole.headers.get("content-type") ?? "" };
  const req = new Request("http://localhost/", { method: "POST", headers, body: await whole.arrayBuffer() });
  return RiderOrderRoute.changeStatus(req, { params: Promise.resolve({ token }) });
}

function finish(step: object, file: Uint8Array<ArrayBuffer> | null = photo): Promise<Response> {
  const form = new FormData();
  form.set("step", JSON.stringify(step));
  if (file) form.set("photo", new Blob([file], { type: "image/jpeg" }), "proof.jpg");
  return send(form);
}

async function refused(res: Response, code: string): Promise<void> {
  assert.equal((await res.json()).error?.code, code);
  const order = await prisma.order.findUniqueOrThrow({ where: { id } });
  assert.equal(order.status, "picked_up", "the order is not finished");
  assert.equal(await prisma.deliveryProof.count({ where: { orderId: id } }), 0);
  assert.deepEqual(readdirSync(dir), [], "no file is left behind");
}

const seen = () => ({ status: "picked_up", riderId, priceUsd: "10.00" });

before(async () => {
  requireLocalDatabase();
  safeToClean = true;
  fakeWhatsapp();
  process.env.APP_URL ||= "http://localhost:3000";
  dir = mkdtempSync(path.join(tmpdir(), "proofs-"));
  process.env.PROOF_DIR = dir;

  await removeTestData(); // left by a run that was stopped halfway
  await prisma.user.create({
    data: { id: staff.userId, name: staff.name, email: "delivery-proof@test.invalid", role: "DISPATCHER" },
  });
  clientId = (await prisma.client.create({ data: { waId: CLIENT_PHONE, name: "Test Client", language: "en" } })).id;
  riderId = (await prisma.rider.create({ data: { phone: RIDER_PHONE, name: "Test Rider" } })).id;
});

// Every test starts with a new order that the rider picked up, and no photos
beforeEach(async () => {
  for (const file of readdirSync(dir)) rmSync(path.join(dir, file));
  const order = await OrderService.create(
    { clientId, service: "package", size: "S", priceUsd: "10", pickup: { lat: 33.8959, lng: 35.4786 }, dropoff },
    staff,
  );
  id = order.id;
  const { riderLink } = await OrderService.changeStatus(
    { id },
    { status: "assigned", riderId, seen: { status: "new", riderId: null, priceUsd: "10.00" } },
    staff,
  );
  token = riderLink!.url.split("/r/")[1];
  assert.equal((await send(JSON.stringify({ status: "picked_up" }))).status, 200); // no photo needed here
});

after(async () => {
  try {
    if (safeToClean) await removeTestData();
    if (dir) rmSync(dir, { recursive: true, force: true });
  } finally {
    await prisma.$disconnect();
  }
});

for (const step of [{ status: "delivered" }, { status: "failed", failReason: "Nobody answered" }]) {
  test(`a rider needs the photo and the location for "${step.status}"`, async () => {
    await refused(await finish({ ...step, location }, null), "PHOTO_NEEDED");
    await refused(await finish(step), "VALIDATION");
    await refused(await send(JSON.stringify({ ...step, location })), "PHOTO_NEEDED");
    await refused(await finish({ ...step, location }, new Uint8Array([1, 2, 3])), "PHOTO_NOT_VALID");
    await refused(await finish({ ...step, location }, new Uint8Array(6 * 1024 * 1024)), "PHOTO_TOO_BIG");

    const res = await finish({ ...step, location });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, step.status);

    const { proof, noProofReason } = await OrderService.getById({ id });
    assert.ok(proof);
    assert.equal(proof.kind, step.status);
    assert.equal(proof.hasPhoto, true);
    assert.equal(proof.distanceM, 111);
    assert.equal(proof.deviceTime?.toISOString(), location.deviceTime);
    assert.ok(Math.abs(Date.now() - proof.takenAt.getTime()) < 60_000, "the time is the server's");
    assert.equal(noProofReason, null);
    assert.deepEqual(await ProofService.getPhoto({ id }), photo, "the same photo comes back");
  });
}

test("when the photo can't be saved the order is not finished, and sending it again works", async (t) => {
  t.mock.method(console, "error", () => {}); // the server logs the error, which is expected here
  const step = { status: "delivered", location };
  const file = path.join(dir, "not-a-folder");
  writeFileSync(file, "");
  process.env.PROOF_DIR = file; // nothing can be saved inside a file
  let res: Response;
  try {
    res = await finish(step);
  } finally {
    process.env.PROOF_DIR = dir;
    rmSync(file);
  }
  assert.equal(res.status, 500);
  await refused(res, "INTERNAL");

  assert.equal((await finish(step)).status, 200);
  assert.equal((await OrderService.getById({ id })).proof?.hasPhoto, true);
});

test("two taps at the same moment finish the order once and keep one photo", async () => {
  const step = { status: "delivered", location };
  const statuses = (await Promise.all([finish(step), finish(step)])).map((res) => res.status);
  assert.equal(statuses.filter((status) => status === 200).length, 1);
  assert.equal(readdirSync(dir).length, 1);
});

test("our staff finish an order without a photo only when they write why", async () => {
  for (const step of [{ status: "delivered" }, { status: "failed", failReason: "Nobody answered" }]) {
    for (const noProofReason of [undefined, "", "   "]) {
      await assert.rejects(OrderService.changeStatus({ id }, { ...step, noProofReason, seen: seen() }, staff), {
        name: "ZodError",
      });
    }
  }
  const body = { status: "delivered", noProofReason: "The rider's phone died", seen: seen() };
  const { order } = await OrderService.changeStatus({ id }, body, staff);
  assert.equal(order.status, "delivered");
  assert.equal(order.noProofReason, "The rider's phone died");
  assert.equal((await OrderService.getById({ id })).proof, null);
  await assert.rejects(ProofService.getPhoto({ id }), { code: "NOT_FOUND" });
});

// Last: the client can't be used after it
test("erasing a client deletes the photos of their orders", async () => {
  assert.equal((await finish({ status: "delivered", location })).status, 200);
  const { file } = await prisma.deliveryProof.findUniqueOrThrow({ where: { orderId: id } });
  assert.ok(file && existsSync(path.join(dir, file)));

  await ClientService.erase({ id: clientId });

  assert.equal(existsSync(path.join(dir, file)), false, "the file is gone");
  assert.equal(await prisma.proofFileToRemove.count({ where: { file } }), 0);
  const { proof } = await OrderService.getById({ id });
  assert.equal(proof?.hasPhoto, false);
  assert.equal(proof?.distanceM, 111, "the time and the place stay");
});
