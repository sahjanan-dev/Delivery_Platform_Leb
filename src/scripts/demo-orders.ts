import { readFileSync } from "node:fs";
import { prisma } from "@/lib/prisma";
import { removeProofFile } from "@/lib/proof-files";
import { AppException } from "@/exceptions/app-exception";
import { AreaRepository } from "@/repository/area-repository";
import { OrderRepository } from "@/repository/order-repository";
import { ZoneRepository } from "@/repository/zone-repository";
import { hashToken, OrderService } from "@/services/order-service";
import { OrderFormService } from "@/services/orderForm-service";
import { RiderOrderService } from "@/services/riderOrder-service";
import type { StaffActor } from "@/types/actor-types";
import type { OrderStatus } from "@/app/generated/prisma/enums";

// Fills the order board with one order per case: "Send a package" (P..) and "Buy & bring" (E..).
// What each order shows is explained in docs/demo-orders.md.
//
//   npx tsx src/scripts/demo-orders.ts           -> only lists the cases (nothing is saved)
//   npx tsx src/scripts/demo-orders.ts --apply   -> removes the old demo orders, then makes them all again
//   npx tsx src/scripts/demo-orders.ts --remove  -> only removes the demo orders
//
// The orders go through the real services, so their history is what the app itself would write. Each case also
// tries what must be refused, and the script fails if the app accepts it.
// Only a database on this computer is accepted, and only the demo's own clients, riders, staff and areas are touched.
// No WhatsApp message is sent from here: the token is emptied below, so the app takes the "not sent" path.

const apply = process.argv.includes("--apply");
const remove = process.argv.includes("--remove");

// No Lebanese number starts with 00 after 961, so these belong to nobody
const CLIENT_PREFIX = "961000001";
const RIDER_PREFIX = "961000002";
const STAFF_PREFIX = "demo-orders-";
const DEMO_AREA = "Demo area (demo-orders.ts)"; // in areas.governorate, which the board does not show

// ---------- People ----------

const dispatcher = (name: string): StaffActor => ({
  type: "USER",
  userId: `${STAFF_PREFIX}${name.toLowerCase()}`,
  name: `Demo ${name}`,
  role: "DISPATCHER",
  businessId: null,
  sessionId: "demo-orders",
  impersonatedBy: null,
});
const sara = dispatcher("Sara");
const omar = dispatcher("Omar");
const riders = { ali: 0, hassan: 0, rami: 0 }; // ids, filled in by makePeople

// ---------- Places ----------

const hamra = { lat: 33.8959, lng: 35.4786, building: "Demo building", floor: "2", landmark: "Hamra main street" };
const bliss = { lat: 33.8993, lng: 35.4812, building: "Demo residence", apartment: "4B", landmark: "Bliss street" };
const achrafieh = { lat: 33.8869, lng: 35.5203, building: "Demo center", landmark: "Sassine square, Achrafieh" };
const verdun = { lat: 33.8869, lng: 35.4836, building: "Demo tower", floor: "7", landmark: "Verdun main street" };
const marMikhael = { lat: 33.8977, lng: 35.5262, landmark: "Armenia street, blue door" };
const jounieh = { lat: 33.9808, lng: 35.6178, landmark: "Jounieh, near the old souk" };
const shop = { lat: 33.8966, lng: 35.4824, landmark: "Demo pharmacy, Hamra" };

// The app names a place by the nearest area. Made only when the database has no areas of its own.
const AREAS = [
  { name: "Hamra", district: "Beirut", lat: 33.8959, lng: 35.4795 },
  { name: "Ras Beirut", district: "Beirut", lat: 33.8998, lng: 35.4808 },
  { name: "Verdun", district: "Beirut", lat: 33.8869, lng: 35.4836 },
  { name: "Achrafieh", district: "Beirut", lat: 33.8869, lng: 35.5203 },
  { name: "Mar Mikhael", district: "Beirut", lat: 33.8977, lng: 35.5262 },
  { name: "Jounieh", district: "Keserwan", lat: 33.9808, lng: 35.6178 },
];

// Where the packages go, one after the other, so the cards are not all the same trip
const DROPOFFS = [achrafieh, verdun, marMikhael];
let trip = 0;

// ---------- Steps ----------

// Clients are named after their case, so the board's cards say what they show
let clientId = 0;

const load = async (id: number) => {
  const order = await OrderRepository.findById(id);
  if (!order) throw new Error(`Order ${id} is missing`);
  return order;
};
const seenNow = async (id: number) => {
  const { status, riderId, priceUsd } = await load(id);
  return { status, riderId, priceUsd };
};

// The client fills in the form of the WhatsApp link
async function form(service: "package" | "errand", details: object): Promise<number> {
  const { url } = await OrderFormService.createLink({ id: clientId, language: "en" }, service);
  return (await OrderFormService.submit({ token: url.split("/o/")[1] }, details)).orderId;
}

// The zone and the nearest area of a point, as the order form finds them
async function locate(place: { lat: number; lng: number }) {
  const [zone, [area]] = await Promise.all([
    ZoneRepository.findContaining(place.lat, place.lng),
    AreaRepository.findNearest(place.lat, place.lng, 1),
  ]);
  return { ...place, zone: zone?.code ?? null, areaId: area?.id ?? null };
}

// The same, for a trip with a fee in zone_prices. The fee is given here so that the demo adds no real price.
async function formWithFee(priceUsd: string): Promise<number> {
  const { url } = await OrderFormService.createLink({ id: clientId, language: "en" }, "package");
  const tokenHash = hashToken(url.split("/o/")[1]);
  const { id: orderFormId } = await prisma.orderForm.findUniqueOrThrow({ where: { tokenHash } });
  const [pickup, dropoff] = await Promise.all([hamra, bliss].map(locate));
  const id = await OrderRepository.createQuote({
    orderFormId, clientId, service: "package", pickup, dropoff, size: "S", priceUsd,
  });
  if (id === null) throw new Error("The form was already submitted");
  return id;
}

// Our staff type in an order the client agreed to on the phone
const typed = async (details: object): Promise<number> => (await OrderService.create({ clientId, ...details }, sara)).id;
const typedPackage = (more: object = {}) =>
  typed({ service: "package", pickup: hamra, dropoff: DROPOFFS[trip++ % DROPOFFS.length], size: "S", priceUsd: "4", ...more });
const typedErrand = (more: object = {}) =>
  typed({ service: "errand", pickup: shop, dropoff: bliss, items: "2 boxes of Panadol", priceUsd: "5", ...more });

const price = async (id: number, priceUsd: string) =>
  OrderService.setPrice({ id }, { priceUsd, seen: await seenNow(id) }, sara);
const staff = async (id: number, body: object, actor = sara) =>
  OrderService.changeStatus({ id }, { ...body, seen: await seenNow(id) }, actor);
const takeBack = async (id: number) => OrderService.takeBack({ id }, { seen: await seenNow(id) }, sara);
const cancel = (id: number, cancelReason: string, cancelNote?: string) =>
  staff(id, { status: "cancelled", cancelReason, cancelNote });

// Gives the order to a rider and returns the token of their link
const links = new Map<number, string>(); // order -> its last link
async function give(id: number, riderId: number): Promise<string> {
  const { riderLink } = await staff(id, { status: "assigned", riderId });
  if (!riderLink) throw new Error("No rider link");
  links.set(id, riderLink.url);
  return riderLink.url.split("/r/")[1];
}
const rider = (token: string, body: object) => RiderOrderService.changeStatus({ token }, body);

// The rider's last step, with a photo taken about 20 m from the drop-off
const photo = new Uint8Array(readFileSync(new URL("./demo-photo.jpg", import.meta.url)));
async function finish(token: string, body: object) {
  const { dropoff } = await RiderOrderService.getByToken({ token });
  const location = {
    lat: dropoff.lat! + 0.0002,
    lng: dropoff.lng!,
    accuracyM: 12,
    deviceTime: new Date().toISOString(),
  };
  return RiderOrderService.changeStatus({ token }, { ...body, location }, photo);
}
const pickUp = (token: string) => rider(token, { status: "picked_up" });

// The client taps a button under the price
const clientTaps = (id: number, seenPriceUsd: string | null) =>
  OrderRepository.answerQuote(id, clientId, seenPriceUsd ? { status: "new", seenPriceUsd } : { status: "cancelled" });

// ---------- Checks ----------

let checks = 0;
function expect(what: string, got: unknown, wanted: unknown): void {
  if (got !== wanted) throw new Error(`${what}: expected ${String(wanted)}, got ${String(got)}`);
  checks++;
}

// The app must refuse this, with this code
async function refused(code: string, what: string, action: () => Promise<unknown>): Promise<void> {
  let got = "accepted";
  try {
    await action();
  } catch (err) {
    // A ZodError becomes VALIDATION in handleError()
    if (err instanceof AppException) got = err.code;
    else if (err instanceof Error && err.name === "ZodError") got = "VALIDATION";
    else throw err;
  }
  expect(what, got, code);
}

// ---------- Cases ----------

type Case = { key: string; name: string; ends: OrderStatus; run: () => Promise<number> };

const CASES: Case[] = [
  // ----- Send a package: before a rider -----
  {
    key: "P01", name: "Automatic fee", ends: "quote",
    run: async () => {
      const id = await formWithFee("3.00");
      await refused("CONFLICT", "a quote given to a rider", () => give(id, riders.ali));
      return id;
    },
  },
  {
    key: "P02", name: "Outside our zones", ends: "quote",
    run: async () => {
      const id = await form("package", { pickup: hamra, dropoff: jounieh, size: "L", items: "A chair" });
      await refused("CONFLICT", "a quote confirmed without a price", () => staff(id, { status: "new" }));
      return id;
    },
  },
  {
    key: "P03", name: "Price changed, old button", ends: "quote",
    run: async () => {
      const id = await form("package", { pickup: hamra, dropoff: jounieh, size: "M" });
      await price(id, "8");
      await price(id, "10");
      expect("Confirm on the old price", await clientTaps(id, "8.00"), "quote");
      return id;
    },
  },
  {
    key: "P04", name: "Client tapped Confirm", ends: "new",
    run: async () => {
      const id = await formWithFee("3.00");
      expect("Confirm", await clientTaps(id, "3.00"), "new");
      expect("No, thanks after Confirm", await clientTaps(id, null), "new");
      await refused("CONFLICT", "a new price after Confirm", () => price(id, "9"));
      return id;
    },
  },
  {
    key: "P05", name: "Client agreed by phone", ends: "new",
    run: async () => {
      const id = await formWithFee("3.00");
      await staff(id, { status: "new" });
      return id;
    },
  },
  {
    key: "P06", name: "Client refused the price", ends: "cancelled",
    run: async () => {
      const id = await formWithFee("3.00");
      expect("No, thanks", await clientTaps(id, null), "cancelled");
      return id;
    },
  },
  {
    key: "P07", name: "Typed in by staff", ends: "new",
    run: async () => {
      await refused("VALIDATION", "a package without a size", () => typedPackage({ size: undefined }));
      return typedPackage({ recipientName: "Demo recipient", recipientPhone: "96100000301", notes: "Call before arriving" });
    },
  },
  // ----- Send a package: with a rider -----
  {
    key: "P08", name: "Rider going to pick up", ends: "assigned",
    run: async () => {
      const id = await typedPackage({ codUsd: "20", codLbp: 900000 });
      const token = await give(id, riders.ali);
      await refused("CONFLICT", "delivered before it was picked up", () => finish(token, { status: "delivered" }));
      await refused("CONFLICT", "failed before it was picked up", () =>
        finish(token, { status: "failed", failReason: "Nobody answered" }),
      );
      return id;
    },
  },
  {
    key: "P09", name: "Rider lost the link", ends: "assigned",
    run: async () => {
      const id = await typedPackage();
      const old = await give(id, riders.ali);
      await give(id, riders.ali);
      await refused("LINK_STOPPED", "the lost link", () => pickUp(old));
      return id;
    },
  },
  {
    key: "P10", name: "Other rider before pickup", ends: "assigned",
    run: async () => {
      const id = await typedPackage();
      const old = await give(id, riders.ali);
      await give(id, riders.hassan);
      await refused("LINK_STOPPED", "the first rider's link", () => pickUp(old));
      return id;
    },
  },
  {
    key: "P11", name: "Taken back before pickup", ends: "new",
    run: async () => {
      const id = await typedPackage();
      const old = await give(id, riders.ali);
      await takeBack(id);
      await refused("LINK_STOPPED", "the link after take back", () => pickUp(old));
      await refused("CONFLICT", "take back without a rider", () => takeBack(id));
      return id;
    },
  },
  {
    key: "P12", name: "Two dispatchers, old board", ends: "assigned",
    run: async () => {
      const id = await typedPackage();
      const oldBoard = await seenNow(id); // Omar opens the order, then Sara gives it to Ali
      await give(id, riders.ali);
      await refused("ORDER_CHANGED", "Omar's cancel from an old board", () =>
        OrderService.changeStatus({ id }, { status: "cancelled", cancelReason: "no_rider", seen: oldBoard }, omar),
      );
      await refused("ORDER_CHANGED", "Omar's other rider from an old board", () =>
        OrderService.changeStatus({ id }, { status: "assigned", riderId: riders.hassan, seen: oldBoard }, omar),
      );
      return id;
    },
  },
  {
    key: "P13", name: "Rider stopped with an order", ends: "assigned",
    run: async () => {
      const id = await typedPackage();
      await give(id, riders.rami);
      await prisma.rider.update({ where: { id: riders.rami }, data: { active: false } });
      await refused("CONFLICT", "a new link for a stopped rider", () => give(id, riders.rami));
      return id;
    },
  },
  {
    key: "P14", name: "Fee changed after giving", ends: "assigned",
    run: async () => {
      const id = await typedPackage();
      await give(id, riders.ali);
      await OrderService.update({ id }, { priceUsd: "6" }, sara);
      expect("Ali's 80% of $6", (await load(id)).riderPayUsd, "4.80");
      return id;
    },
  },
  {
    key: "P15", name: "On the way, cash to collect", ends: "picked_up",
    run: async () => {
      const id = await typedPackage({ codUsd: "35.50" });
      const token = await give(id, riders.hassan);
      await pickUp(token);
      await refused("CONFLICT", "picked up twice", () => pickUp(token));
      await refused("CONFLICT", "details changed after pickup", () => OrderService.update({ id }, { notes: "x" }, sara));
      return id;
    },
  },
  {
    key: "P16", name: "Other rider after pickup", ends: "assigned",
    run: async () => {
      const id = await typedPackage();
      await pickUp(await give(id, riders.ali));
      await give(id, riders.hassan);
      expect("pickup time after the change of rider", (await load(id)).pickedUpAt, null);
      return id;
    },
  },
  {
    key: "P17", name: "Taken back after pickup", ends: "new",
    run: async () => {
      const id = await typedPackage();
      await pickUp(await give(id, riders.ali));
      await takeBack(id);
      return id;
    },
  },
  // ----- Send a package: the end -----
  {
    key: "P18", name: "Delivered, cash is right", ends: "delivered",
    run: async () => {
      const id = await typedPackage({ codUsd: "20" });
      const token = await give(id, riders.ali);
      await pickUp(token);
      await refused("VALIDATION", "delivered without the location", () => rider(token, { status: "delivered" }));
      await finish(token, { status: "delivered", collectedUsd: "20" });
      await refused("ORDER_FINISHED", "the link after delivery", () => RiderOrderService.getByToken({ token }));
      await refused("CONFLICT", "cancel after delivery", () => cancel(id, "client_asked"));
      return id;
    },
  },
  {
    key: "P19", name: "Delivered, cash missing", ends: "delivered",
    run: async () => {
      const id = await typedPackage({ codUsd: "20" });
      const token = await give(id, riders.ali);
      await pickUp(token);
      await finish(token, { status: "delivered", collectedUsd: "15" });
      return id;
    },
  },
  {
    key: "P20", name: "Asked dollars, paid pounds", ends: "delivered",
    run: async () => {
      const id = await typedPackage({ codUsd: "20" });
      const token = await give(id, riders.hassan);
      await pickUp(token);
      await finish(token, { status: "delivered", collectedLbp: 1790000 });
      return id;
    },
  },
  {
    key: "P21", name: "Rider phoned, staff did it", ends: "delivered",
    run: async () => {
      const id = await typedPackage();
      await give(id, riders.hassan);
      await staff(id, { status: "picked_up" });
      await refused("VALIDATION", "finished by staff without saying why there is no photo", () =>
        staff(id, { status: "delivered" }, omar),
      );
      await staff(id, { status: "delivered", noProofReason: "Hassan's phone died" }, omar);
      return id;
    },
  },
  {
    key: "P22", name: "Failed, nobody answered", ends: "failed",
    run: async () => {
      const id = await typedPackage();
      const token = await give(id, riders.ali);
      await pickUp(token);
      await refused("VALIDATION", "failed without a reason", () => finish(token, { status: "failed" }));
      await finish(token, { status: "failed", failReason: "Nobody answered" });
      await refused("CONFLICT", "a failed order given again", () => give(id, riders.ali));
      return id;
    },
  },
  {
    key: "P23", name: "Second try after a fail", ends: "new",
    run: () => typedPackage({ notes: "Second try of the failed order of P22" }),
  },
  {
    key: "P24", name: "Cancelled, rider on the way", ends: "cancelled",
    run: async () => {
      const id = await typedPackage();
      const token = await give(id, riders.ali);
      await cancel(id, "client_asked");
      await refused("LINK_STOPPED", "the link after cancel", () => pickUp(token));
      return id;
    },
  },
  {
    key: "P25", name: "Cancelled after pickup", ends: "cancelled",
    run: async () => {
      const id = await typedPackage();
      await pickUp(await give(id, riders.hassan));
      await cancel(id, "wrong_details", "Wrong package. The rider brings it back to the sender.");
      return id;
    },
  },
  {
    key: "P26", name: "Same order twice", ends: "cancelled",
    run: async () => {
      const id = await formWithFee("3.00");
      await cancel(id, "duplicate");
      return id;
    },
  },
  // ----- Buy & bring: before a rider -----
  {
    key: "E01", name: "Needs our price", ends: "quote",
    run: () => form("errand", { pickup: shop, dropoff: bliss, items: "2 boxes of Panadol, 1 thermometer" }),
  },
  {
    key: "E02", name: "Price sent, no answer yet", ends: "quote",
    run: async () => {
      const id = await form("errand", { pickup: shop, dropoff: achrafieh, items: "Shawarma x3, no pickles" });
      // Emptied token -> false, as when the client has not written for 24 hours: call them
      expect("the client was told", (await price(id, "5")).clientTold, false);
      return id;
    },
  },
  {
    key: "E03", name: "Client can't be reached", ends: "cancelled",
    run: async () => {
      const id = await form("errand", { pickup: shop, dropoff: bliss, items: "Printer paper" });
      await price(id, "5");
      await cancel(id, "client_unreachable", "Called 3 times");
      return id;
    },
  },
  {
    key: "E04", name: "Confirmed, needs a rider", ends: "new",
    run: async () => {
      const id = await form("errand", { pickup: shop, dropoff: bliss, items: "Baby milk, stage 2" });
      await price(id, "4.50");
      expect("Confirm", await clientTaps(id, "4.50"), "new");
      return id;
    },
  },
  {
    key: "E05", name: "Typed in by staff", ends: "new",
    run: async () => {
      await refused("PRICE_NEEDED", "Buy & bring without a price", () => typedErrand({ priceUsd: undefined }));
      await refused("VALIDATION", "Buy & bring without items", () => typedErrand({ items: undefined }));
      return typedErrand();
    },
  },
  {
    key: "E06", name: "No rider free", ends: "cancelled",
    run: async () => {
      const id = await typedErrand();
      await cancel(id, "no_rider");
      return id;
    },
  },
  // ----- Buy & bring: with a rider -----
  {
    key: "E07", name: "Rider going to the shop", ends: "assigned",
    run: async () => {
      const id = await typedErrand();
      await give(id, riders.hassan);
      return id;
    },
  },
  {
    key: "E08", name: "Item changed at the shop", ends: "assigned",
    run: async () => {
      const id = await typedErrand();
      await give(id, riders.ali);
      await refused("BAD_REQUEST", "the items cleared", () => OrderService.update({ id }, { items: null }, sara));
      await OrderService.update({ id }, { items: "1 box of Panadol + 1 box of Advil (no more Panadol)" }, sara);
      return id;
    },
  },
  {
    key: "E09", name: "Shop closed", ends: "cancelled",
    run: async () => {
      const id = await typedErrand();
      const token = await give(id, riders.ali);
      // The rider has nothing yet, so they can't tap "could not deliver": they call, and our staff cancel
      await refused("CONFLICT", "failed before buying", () => finish(token, { status: "failed", failReason: "Closed" }));
      await refused("VALIDATION", '"other" without a note', () => cancel(id, "other"));
      await cancel(id, "other", "The shop is closed");
      return id;
    },
  },
  {
    key: "E10", name: "Bought, on the way", ends: "picked_up",
    run: async () => {
      const id = await typedErrand();
      await pickUp(await give(id, riders.ali));
      return id;
    },
  },
  {
    key: "E11", name: "Other rider after buying", ends: "assigned",
    run: async () => {
      const id = await typedErrand();
      await pickUp(await give(id, riders.ali));
      await give(id, riders.hassan);
      return id;
    },
  },
  // ----- Buy & bring: the end -----
  {
    key: "E12", name: "Delivered, no amount set", ends: "delivered",
    run: async () => {
      const id = await typedErrand();
      const token = await give(id, riders.ali);
      await pickUp(token);
      await finish(token, { status: "delivered", collectedUsd: "12.75" });
      return id;
    },
  },
  {
    key: "E13", name: "Delivered, no cash entered", ends: "delivered",
    run: async () => {
      const id = await typedErrand();
      const token = await give(id, riders.hassan);
      await pickUp(token);
      await finish(token, { status: "delivered" });
      return id;
    },
  },
  {
    key: "E14", name: "Delivered, cash missing", ends: "delivered",
    run: async () => {
      const id = await typedErrand({ codUsd: "30" });
      const token = await give(id, riders.hassan);
      await pickUp(token);
      await finish(token, { status: "delivered", collectedUsd: "25" });
      return id;
    },
  },
  {
    key: "E15", name: "Client refused the goods", ends: "failed",
    run: async () => {
      const id = await typedErrand();
      const token = await give(id, riders.ali);
      await pickUp(token);
      await finish(token, { status: "failed", failReason: "They refused it" });
      return id;
    },
  },
  {
    key: "E16", name: "Cancelled after buying", ends: "cancelled",
    run: async () => {
      const id = await typedErrand();
      await pickUp(await give(id, riders.hassan));
      await cancel(id, "client_asked", "Already bought. Rider returns the goods to the shop.");
      return id;
    },
  },
];

// ---------- Making and removing ----------

async function removeDemo(): Promise<number> {
  const demoClient = { waId: { startsWith: CLIENT_PREFIX } };
  // Proofs are not tied to their order in the database, so they are removed here, with their files
  const ids = (await prisma.order.findMany({ where: { client: demoClient }, select: { id: true } })).map((o) => o.id);
  const proofs = await prisma.deliveryProof.findMany({ where: { orderId: { in: ids } }, select: { file: true } });
  const [, , orders] = await prisma.$transaction([
    prisma.waMessage.deleteMany({ where: demoClient }),
    prisma.deliveryProof.deleteMany({ where: { orderId: { in: ids } } }),
    prisma.order.deleteMany({ where: { client: demoClient } }), // with their history and links
    prisma.client.deleteMany({ where: demoClient }), // with their forms
    prisma.user.deleteMany({ where: { id: { startsWith: STAFF_PREFIX } } }),
  ]);
  for (const { file } of proofs) if (file) await removeProofFile(file);
  // A demo rider given to one of your own orders is kept: the database refuses to delete them
  await prisma.rider.deleteMany({
    where: { phone: { startsWith: RIDER_PREFIX }, orders: { none: {} }, OrderAssigments: { none: {} } },
  });
  // An area that one of your own orders or addresses uses is kept, so that place does not lose its name
  await prisma.area.deleteMany({
    where: {
      governorate: DEMO_AREA,
      OrderpickupArea: { none: {} },
      OrderdropoffArea: { none: {} },
      Addresses: { none: {} },
    },
  });
  return orders.count;
}

async function makePeople(): Promise<void> {
  // They have no password, so nobody can sign in as them
  await prisma.user.createMany({
    data: [
      { id: sara.userId, name: sara.name, email: "sara@demo-orders.invalid", role: "DISPATCHER" },
      { id: omar.userId, name: omar.name, email: "omar@demo-orders.invalid", role: "DISPATCHER" },
    ],
  });
  const people = [
    { key: "ali", name: "Demo Ali", phone: `${RIDER_PREFIX}01`, language: "ar", payPercent: 80 },
    { key: "hassan", name: "Demo Hassan", phone: `${RIDER_PREFIX}02`, language: "en", payPercent: 70 },
    { key: "rami", name: "Demo Rami", phone: `${RIDER_PREFIX}03`, language: "en", payPercent: 80 },
  ] as const;
  for (const { key, ...data } of people) {
    const saved = await prisma.rider.upsert({
      where: { phone: data.phone },
      create: data,
      update: { ...data, active: true },
    });
    riders[key] = saved.id;
  }
}

async function makeAreas(): Promise<void> {
  if ((await prisma.area.count({ where: { governorate: { not: DEMO_AREA } } })) > 0) return; // yours are used
  for (const { name, district, lat, lng } of AREAS) {
    if (await prisma.area.findUnique({ where: { name }, select: { id: true } })) continue;
    const centroid = { type: "Point" as const, coordinates: [lng, lat] as [number, number] };
    await AreaRepository.create({ name, district, governorate: DEMO_AREA, centroid });
  }
}

async function main(): Promise<void> {
  const { hostname, port, pathname } = new URL(process.env.DATABASE_URL ?? "");
  console.log(`Database: ${hostname}:${port || 5432}${pathname}`);

  if (!apply && !remove) {
    for (const c of CASES) console.log(`  ${c.key}  ${c.name.padEnd(30)} -> ${c.ends}`);
    return console.log("\nNothing was saved. Add --apply to make these orders, --remove to remove them.");
  }
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error("This is not a database on this computer. Demo orders are only for local use.");
  }

  console.log(`Removed ${await removeDemo()} old demo orders.`);
  if (!apply) return;

  // Empty -> lib/whatsapp.ts throws before it calls Meta, and the app goes on as when WhatsApp refuses a message
  process.env.WHATSAPP_ACCESS_TOKEN = "";
  const logError = console.error;
  console.error = (...args: unknown[]) => {
    if (!String(args[0]).startsWith("[WhatsappService]")) logError(...args);
  };

  await makePeople();
  await makeAreas();
  const made: { id: number; case: Case }[] = [];
  // From the last to the first: the board shows the newest first, so P01 ends up at the top
  for (const [i, c] of [...CASES.entries()].reverse()) {
    const waId = `${CLIENT_PREFIX}${String(i + 1).padStart(2, "0")}`;
    const client = await prisma.client.create({ data: { waId, name: `${c.key} ${c.name}`, language: "en" } });
    clientId = client.id;
    try {
      const id = await c.run();
      const order = await load(id);
      expect("the status at the end", order.status, c.ends);
      expect("both areas are known", Boolean(order.pickupArea && order.dropoffArea), true);
      made.unshift({ id, case: c });
    } catch (err) {
      throw new Error(`${c.key} ${c.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const { id, case: c } of made) {
    const open = c.ends === "assigned" || c.ends === "picked_up";
    console.log(`  #${String(id).padEnd(5)} ${c.key}  ${c.name.padEnd(30)} ${c.ends}${open ? `  ${links.get(id)}` : ""}`);
  }
  console.log(`\nMade ${made.length} orders. ${checks} checks passed.`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
