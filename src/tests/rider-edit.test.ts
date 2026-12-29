import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { prisma } from "@/lib/prisma";
import { RiderService } from "@/services/rider-service";
import { requireLocalDatabase } from "./local-database";

// Two admins editing the same rider must not undo each other's work.

const PHONE = "96100000501"; // belongs to nobody, and no other test uses it
let id = 0;
let safeToClean = false;

const removeTestData = () => prisma.rider.deleteMany({ where: { phone: PHONE } });
const saved = () =>
  prisma.rider.findUniqueOrThrow({ where: { id }, select: { name: true, payPercent: true, active: true } });
const changed = { status: 409, code: "RIDER_CHANGED" };

before(() => {
  requireLocalDatabase();
  safeToClean = true;
});
beforeEach(async () => {
  await removeTestData();
  id = (await prisma.rider.create({ data: { phone: PHONE, name: "Test Rider", payPercent: 80 } })).id;
});
after(async () => {
  try {
    if (safeToClean) await removeTestData();
  } finally {
    await prisma.$disconnect();
  }
});

test("an edit from an old screen is refused, and saves nothing", async () => {
  await RiderService.update({ id }, { payPercent: 70, seen: { payPercent: 80 } });
  const old = { name: "Other", payPercent: 60, seen: { name: "Test Rider", payPercent: 80 } };
  await assert.rejects(RiderService.update({ id }, old), changed);
  assert.deepEqual(await saved(), { name: "Test Rider", payPercent: 70, active: true });
});

test("of two edits of the same field at the same moment, only one is saved", async () => {
  const results = await Promise.allSettled(
    [10, 20, 30, 40].map((payPercent) => RiderService.update({ id }, { payPercent, seen: { payPercent: 80 } })),
  );
  const done = results.filter((r) => r.status === "fulfilled");
  assert.equal(done.length, 1);
  assert.equal((await saved()).payPercent, done[0].value.payPercent);
  for (const r of results) if (r.status === "rejected") assert.equal(r.reason.code, "RIDER_CHANGED");
});

test("edits of different fields do not block each other", async () => {
  await RiderService.update({ id }, { name: "New Name", seen: { name: "Test Rider" } });
  await RiderService.update({ id }, { payPercent: 60, seen: { payPercent: 80 } });
  await RiderService.update({ id }, { active: false, seen: { active: true } });
  assert.deepEqual(await saved(), { name: "New Name", payPercent: 60, active: false });
});

test("the old value is required, and a missing rider is a 404", async () => {
  const zodError = { name: "ZodError" };
  await assert.rejects(RiderService.update({ id }, { payPercent: 60 }), zodError);
  await assert.rejects(RiderService.update({ id }, { payPercent: 60, seen: { name: "Test Rider" } }), zodError);
  await assert.rejects(RiderService.update({ id }, { seen: { payPercent: 80 } }), zodError);
  await assert.rejects(RiderService.update({ id: 2147483647 }, { payPercent: 60, seen: { payPercent: 80 } }), {
    status: 404,
  });
});
