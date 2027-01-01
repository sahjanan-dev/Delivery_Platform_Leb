import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { prisma } from "@/lib/prisma";
import { ZoneRepository } from "@/repository/zone-repository";
import { automaticPrice } from "@/services/order-service";
import { ZonePriceService } from "@/services/zonePrice-service";
import { requireLocalDatabase } from "./local-database";

// The fee of a trip comes from the price table, and two admins can't undo each other's change.

const [FROM, TO] = ["TEST_PRICE_1", "TEST_PRICE_2"]; // no other test uses these zones
const there = { fromZone: FROM, toZone: TO };
const back = { fromZone: TO, toZone: FROM };
let safeToClean = false;

const removePrices = () => prisma.zonePrice.deleteMany({ where: { fromZone: { in: [FROM, TO] } } });
async function removeTestData() {
  await removePrices();
  await prisma.zone.deleteMany({ where: { code: { in: [FROM, TO] } } });
}

before(async () => {
  requireLocalDatabase();
  safeToClean = true;
  await removeTestData();
  for (const [i, code] of [FROM, TO].entries()) {
    // Small squares in the ocean, so they never catch the pin of another test
    const ring = [[i, 0], [i + 0.1, 0], [i + 0.1, 0.1], [i, 0.1], [i, 0]] as [number, number][];
    await ZoneRepository.create({ code, name: code, geometry: { type: "Polygon", coordinates: [ring] } });
  }
});
beforeEach(async () => {
  await removePrices();
  await ZonePriceService.create({ ...there, priceUsd: "4" });
});
after(async () => {
  try {
    if (safeToClean) await removeTestData();
  } finally {
    await prisma.$disconnect();
  }
});

test("a package gets the price of its trip, and each direction has its own", async () => {
  assert.equal(await automaticPrice("package", FROM, TO), "4.00");
  assert.equal(await automaticPrice("package", TO, FROM), null); // not set: our staff price it
  await ZonePriceService.create({ ...back, priceUsd: 7.5 });
  assert.equal(await automaticPrice("package", TO, FROM), "7.50");
  assert.equal(await automaticPrice("package", FROM, TO), "4.00");
});

test("Buy & bring and a place outside the zones have no automatic price", async () => {
  assert.equal(await automaticPrice("errand", FROM, TO), null);
  assert.equal(await automaticPrice("package", FROM, null), null);
  assert.equal(await automaticPrice("package", null, TO), null);
});

test("a changed price counts for the next order", async () => {
  await ZonePriceService.update(there, { priceUsd: "4.50", seen: { priceUsd: "4" } }); // "4" and "4.00" are the same
  assert.equal(await automaticPrice("package", FROM, TO), "4.50");
});

test("a change from an old screen is refused, and saves nothing", async () => {
  await ZonePriceService.update(there, { priceUsd: "5", seen: { priceUsd: "4.00" } });
  await assert.rejects(ZonePriceService.update(there, { priceUsd: "9", seen: { priceUsd: "4.00" } }), {
    status: 409,
    code: "PRICE_CHANGED",
  });
  assert.equal(await automaticPrice("package", FROM, TO), "5.00");
});

test("of two changes at the same moment, only one is saved", async () => {
  const results = await Promise.allSettled(
    ["5", "6", "7", "8"].map((priceUsd) => ZonePriceService.update(there, { priceUsd, seen: { priceUsd: "4" } })),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});

test("a wrong price, a missing seen, a second price for a trip and an unknown zone are refused", async () => {
  const zodError = { name: "ZodError" };
  const seen = { priceUsd: "4" };
  for (const priceUsd of ["-1", "abc", "1.234", ""]) {
    await assert.rejects(ZonePriceService.update(there, { priceUsd, seen }), zodError);
  }
  await assert.rejects(ZonePriceService.update(there, { priceUsd: "5" }), zodError);
  await assert.rejects(ZonePriceService.create({ ...there, priceUsd: "5" }), { status: 409 });
  await assert.rejects(ZonePriceService.create({ fromZone: FROM, toZone: "NO_SUCH", priceUsd: "5" }), { status: 404 });
  await assert.rejects(ZonePriceService.update(back, { priceUsd: "5", seen }), { status: 404 });
});
