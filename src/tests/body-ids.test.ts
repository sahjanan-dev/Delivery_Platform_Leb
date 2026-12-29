import assert from "node:assert/strict";
import { test } from "node:test";
import { createAddress, listAddress, updateAddress } from "@/types/address-type";
import { clientId, createClient, updateClient } from "@/types/client-type";
import { createClientPhone } from "@/types/clientPhone-type";
import { changeOrderStatus, createOrder, orderId } from "@/types/order-type";

// An id in a JSON body must be a real number: a broken request must never point to someone else's record.

const place = { lat: 33.89, lng: 35.48 };
const seen = { status: "new", riderId: null, priceUsd: "3" };

// Each one puts the id where the body has it
const BODIES: Record<string, (id: unknown) => { success: boolean }> = {
  "address clientId": (id) => createAddress.safeParse({ clientId: id }),
  "address areaId": (id) => updateAddress.safeParse({ areaId: id }),
  "new client areaId": (id) => createClient.safeParse({ waId: "70123456", areaId: id }),
  "client areaId": (id) => updateClient.safeParse({ areaId: id }),
  "phone clientId": (id) => createClientPhone.safeParse({ clientId: id, phone: "70123456", kind: "mobile" }),
  "order clientId": (id) =>
    createOrder.safeParse({ clientId: id, service: "package", size: "S", pickup: place, dropoff: place }),
  "order addressId": (id) =>
    createOrder.safeParse({ clientId: 1, service: "package", size: "S", pickup: { addressId: id }, dropoff: place }),
  "order riderId": (id) => changeOrderStatus.safeParse({ status: "assigned", riderId: id, seen }),
  "seen riderId": (id) => changeOrderStatus.safeParse({ status: "new", seen: { ...seen, riderId: id } }),
};

for (const [name, parse] of Object.entries(BODIES)) {
  test(`${name}: only a positive whole number is accepted`, () => {
    assert.equal(parse(7).success, true, "7");
    for (const bad of [true, "7", "", [7], 0, -1, 1.5]) assert.equal(parse(bad).success, false, JSON.stringify(bad));
  });
}

test("an id in the URL is a string, and still works", () => {
  assert.deepEqual(orderId.parse({ id: "7" }), { id: 7 });
  assert.deepEqual(clientId.parse({ id: "7" }), { id: 7 });
  assert.equal(listAddress.parse({ clientId: "7" }).clientId, 7);
  for (const bad of ["", "abc", "0", "true"]) assert.equal(orderId.safeParse({ id: bad }).success, false, bad);
});
