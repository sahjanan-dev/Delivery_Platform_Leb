import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { prisma } from "@/lib/prisma";
import { OrderService } from "@/services/order-service";
import { RiderService } from "@/services/rider-service";
import type { StaffActor } from "@/types/actor-types";
import { fakeWhatsapp } from "./fake-whatsapp";
import { requireLocalDatabase } from "./local-database";

// The rider's share is copied into the order when it is given to them, so a new share never changes an old order.
// Goes through the real services and the database on this computer:  npm test

// No Lebanese number starts with 00 after 961, so these belong to nobody (demo-orders.ts uses 1 and 2 at the end)
const CLIENT_PHONE = "96100000301";
const RIDER_PHONE = "96100000401";
const OTHER_RIDER_PHONE = "96100000402";

const staff: StaffActor = {
  type: "USER",
  userId: "test-rider-share",
  name: "Test Staff",
  role: "DISPATCHER",
  businessId: null,
  sessionId: "test-rider-share",
  impersonatedBy: null,
};

let clientId = 0;
let riderId = 0;
let otherRiderId = 0;
let safeToClean = false;

// Only touches what this test makes. Orders go first: the database refuses to delete a client or rider with orders.
async function removeTestData(): Promise<void> {
  await prisma.waMessage.deleteMany({ where: { waId: CLIENT_PHONE } });
  await prisma.order.deleteMany({ where: { client: { waId: CLIENT_PHONE } } }); // with their history and links
  await prisma.client.deleteMany({ where: { waId: CLIENT_PHONE } });
  await prisma.rider.deleteMany({ where: { phone: { in: [RIDER_PHONE, OTHER_RIDER_PHONE] } } });
  await prisma.user.deleteMany({ where: { id: staff.userId } });
}

// A new $10 order, given to the rider
async function givenOrder(): Promise<number> {
  const { id } = await OrderService.create(
    {
      clientId,
      service: "package",
      size: "S",
      priceUsd: "10",
      pickup: { lat: 33.8959, lng: 35.4786 },
      dropoff: { lat: 33.8869, lng: 35.5203 },
    },
    staff,
  );
  const seen = { status: "new", riderId: null, priceUsd: "10.00" };
  await OrderService.changeStatus({ id }, { status: "assigned", riderId, seen }, staff);
  return id;
}

// Read from the table itself, not from what the service returns
async function savedShare(id: number) {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id },
    select: { riderPayPercent: true, riderPayUsd: true },
  });
  return { percent: order.riderPayPercent, usd: order.riderPayUsd?.toFixed(2) };
}

before(async () => {
  requireLocalDatabase();
  safeToClean = true;
  fakeWhatsapp();
  process.env.APP_URL ||= "http://localhost:3000"; // needed to make the rider's link

  await removeTestData(); // left by a run that was stopped halfway
  await prisma.user.create({
    data: { id: staff.userId, name: staff.name, email: "rider-share@test.invalid", role: "DISPATCHER" },
  });
  clientId = (await prisma.client.create({ data: { waId: CLIENT_PHONE, name: "Test Client", language: "en" } })).id;
  // Not through RiderService.create: it would refuse or rewrite a number that belongs to nobody
  riderId = (await prisma.rider.create({ data: { phone: RIDER_PHONE, name: "Test Rider", payPercent: 80 } })).id;
  otherRiderId = (await prisma.rider.create({ data: { phone: OTHER_RIDER_PHONE, name: "Other Rider", payPercent: 70 } }))
    .id;
});

// Every test starts with the rider at 80%
beforeEach(async () => {
  await prisma.rider.update({ where: { id: riderId }, data: { payPercent: 80 } });
});

after(async () => {
  try {
    if (safeToClean) await removeTestData();
  } finally {
    await prisma.$disconnect();
  }
});

test("a new share counts only for the orders given after it is saved", async () => {
  const oldOrder = await givenOrder();
  assert.deepEqual(await savedShare(oldOrder), { percent: 80, usd: "8.00" });

  await RiderService.update({ id: riderId }, { payPercent: 50, seen: { payPercent: 80 } });

  assert.deepEqual(await savedShare(oldOrder), { percent: 80, usd: "8.00" }, "the old order keeps the old share");
  assert.deepEqual(await savedShare(await givenOrder()), { percent: 50, usd: "5.00" }, "a new order gets the new share");

  // A new fee is worked out again at the percent of the order, not at the rider's percent now
  await OrderService.update({ id: oldOrder }, { priceUsd: "20" }, staff);
  assert.deepEqual(await savedShare(oldOrder), { percent: 80, usd: "16.00" }, "a new fee keeps the old percent");
});

test("the same rider given the order again keeps its old share, another rider gets their own", async () => {
  const id = await givenOrder();
  await RiderService.update({ id: riderId }, { payPercent: 50, seen: { payPercent: 80 } });

  // The rider lost the link, so our staff make a new one
  const seen = { status: "assigned", riderId, priceUsd: "10.00" };
  const { riderLink } = await OrderService.changeStatus({ id }, { status: "assigned", riderId, seen }, staff);
  assert.ok(riderLink, "a new link is made");
  assert.deepEqual(await savedShare(id), { percent: 80, usd: "8.00" }, "the same rider keeps the old share");

  await OrderService.changeStatus({ id }, { status: "assigned", riderId: otherRiderId, seen }, staff);
  assert.deepEqual(await savedShare(id), { percent: 70, usd: "7.00" }, "another rider gets their own share");
});
