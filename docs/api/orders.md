# Orders API contract (staff)

For ADMIN and DISPATCHER only (401 when not signed in, 403 for a BUSINESS user).

| Method | URL | Purpose | Success |
|---|---|---|---|
| GET | `/api/orders` | List, newest first | 200 |
| POST | `/api/orders` | Type in an order for a client | 201 |
| GET | `/api/orders/:id` | One order with its history (`events`) | 200 |
| GET | `/api/orders/:id/proof` | The rider's photo (a JPEG) | 200 |
| PATCH | `/api/orders/:id` | Change the details | 200 |
| POST | `/api/orders/:id/price` | Set the fee of a quote and send it to the client | 200 |
| POST | `/api/orders/:id/status` | Move the order: confirm, give to a rider, picked up, delivered, failed, cancel | 200 |
| POST | `/api/orders/:id/take-back` | Take the order back from its rider | 200 |
| POST | `/api/orders/:id/retry` | Try a failed order again, as a new order | 201 |

Riders are managed in [riders.md](riders.md).

## Who sets the fee

| Order | Fee |
|---|---|
| Package between two zones that have a price | Automatic, from `zone_prices` |
| Buy & bring, a point outside our zones, or no price for the trip | Our staff |

An order form without an automatic fee is saved as a `quote` with `priceUsd: null`.
The staff find it with `GET /api/orders?needsPrice=true`.

## GET /api/orders

Filters, all optional: `status`, `service`, `needsPrice`, `clientId`, `riderId`, `businessId`, `from` (included),
`to` (not included), `limit` (1–100, default 20), `offset`. Send `from` and `to` with a time zone
(`2026-12-11T00:00:00+02:00`).

## GET /api/orders/:id

The order, and its history in `events`, oldest first. Each line says who did it:

```json
{ "id": 9, "type": "cancelled", "fromStatus": "assigned", "toStatus": "cancelled", "actorType": "USER",
  "actorUserId": "u_12", "actorRiderId": null, "actorName": "Sara", "createdAt": "2026-12-21T16:20:10.000Z" }
```

`actorType`: `USER` (our staff), `RIDER`, `CUSTOMER` (the client, on WhatsApp or the order form) or `SYSTEM`.
`actorName` is the staff member's or the rider's name, so staff know whom to ask. It is `null` for the client and
the system, and when that user or rider was deleted.

`proof` is what the rider sent when they finished the order. It is `null` when no rider did (see `noProofReason`):

```json
{ "kind": "delivered", "takenAt": "2026-12-30T14:05:03.000Z", "deviceTime": "2026-12-30T14:05:00.000Z",
  "lat": 33.8871, "lng": 35.5203, "accuracyM": 12, "distanceM": 22, "hasPhoto": true }
```

`distanceM` is the distance from the drop-off, `null` when the order has no point there. It never blocks the rider.

## GET /api/orders/:id/proof

The photo itself, `image/jpeg`, never cached. 404 when the order has none. Erasing a client's personal data deletes the
photos of their orders (`hasPhoto: false`); the time and the place stay.

## POST /api/orders

```json
{
  "clientId": 7,
  "service": "package",
  "pickup": { "addressId": 12 },
  "dropoff": { "lat": 33.8869, "lng": 35.5203, "building": "Sassine Center" },
  "size": "S"
}
```

- The client already agreed, so the order starts as `new`. No WhatsApp message is sent.
- A place needs an `addressId` (one of this client's), a point (`lat` + `lng`) or a `zone`. Fields sent with an
  `addressId` replace the ones of the saved address. Zone and area are found from the point when not sent.
- `size` is required for a package, `items` for an errand.
- `priceUsd` is required when the fee is not automatic (400 `PRICE_NEEDED`).
- Optional: `recipientName`, `recipientPhone`, `notes`, `codUsd`, `codLbp`.
- 409 when the client is `blocked`, `do_not_deliver` or erased.

## PATCH /api/orders/:id

Same fields as above except `clientId` and `service`. Only while the order is `quote`, `new` or `assigned` (else 409).

- `null` clears a field. `pickup` and `dropoff` replace the whole place.
- Moving a place does not change the price.
- The price of a `quote` is refused here (409): use `/price`, so the client is told.

## POST /api/orders/:id/price

```json
{ "priceUsd": "6.50", "seen": { "status": "quote", "riderId": null, "priceUsd": null } }
```

`priceUsd` is the new fee. `seen` is the order as the board showed it, with the fee it had then (`null` when not set).
If the order is not what `seen` says any more, nothing changes, the client gets no message and the answer is
409 `ORDER_CHANGED`: an old board must not send an old fee again.

Only for a `quote` (else 409). The client gets the price on WhatsApp with **Confirm** and **No, thanks**.

- Sending the same price again sends the message again.
- The Confirm button holds the price it was sent with. If the price changed since, tapping the old button confirms
  nothing: the client gets the new price to confirm.

## POST /api/orders/:id/status

Every body also has `seen`: the order as the board showed it when our staff tapped.

```json
{ "status": "new", "seen": { "status": "quote", "riderId": null, "priceUsd": "6.50" } }
```

If the order's status, rider or fee is not what `seen` says any more, nothing changes and the answer is
409 `ORDER_CHANGED`: a board left open must not undo what a colleague did meanwhile.

| Body (plus `seen`) | Allowed from | Effect |
|---|---|---|
| `{ "status": "new" }` | `quote` with a price | Confirms for the client (they said yes by phone), at the fee in `seen` |
| `{ "status": "assigned", "riderId": 4 }` | `new`, `assigned`, `picked_up` | Gives it to a rider and answers with their link (see below) |
| `{ "status": "picked_up" }` | `assigned` | The rider has the goods |
| `{ "status": "delivered", "collectedUsd": "20", "collectedLbp": 900000, "noProofReason": "..." }` | `picked_up` | Delivered. Both amounts optional: the cash the rider collected |
| `{ "status": "failed", "failReason": "...", "noProofReason": "..." }` | `picked_up` | Could not deliver |
| `{ "status": "cancelled", "cancelReason": "...", "cancelNote": "..." }` | `quote`, `new`, `assigned`, `picked_up` | Cancels and tells the client. A rider's link stops working |

`cancelReason`: `client_asked`, `client_unreachable`, `duplicate`, `wrong_details`, `no_rider`, `client_declined`,
`other` (then `cancelNote` is required).

### Giving an order to a rider

- The rider must be active (else 409).
- The rider's pay is copied into the order: `riderPayPercent` (their percent now) and `riderPayUsd` (that share of the
  fee, to the cent). Changing the rider's percent later never changes this order. Changing the order's fee does.
- The answer has `riderLink`: `url`, the rider's private page for this order, and `rider`, the rider it was made for.
  Show and send the link with that `rider`, not with the order's rider on screen, which may be older ([rider-order.md](rider-order.md)). **It is shown only this once.** Send it to the
  rider. Lost it? Give the order to the same rider again: that makes a new link and stops the old one. The order keeps
  the `riderPayPercent` it already had, even when the rider's percent changed since.
- Giving it to another rider stops the previous rider's link. A picked up order given to another rider is
  `assigned` again: the new rider has to pick it up.
- `delivered` and `failed` stop the link too.

Our staff can do the rider's steps (`picked_up`, `delivered`, `failed`) when the rider calls. They have no photo to
send, so `delivered` and `failed` need `noProofReason`: why the rider could not do it on their page (their phone died).
It is saved on the order, and the board shows "No photo" with it.
The client gets a WhatsApp message at each step: `assigned` (with the rider's name), `picked_up`, `delivered` and `failed`.
The `failReason` is not in it. A new link for the same rider sends nothing.

## POST /api/orders/:id/retry

```json
{ "priceUsd": "3.00", "seen": { "status": "failed", "riderId": 4, "priceUsd": "5.00" } }
```

**201**, like `/status`: `{ order, clientTold }`, where `order` is the **new** order. It has the same details, the fee
in `priceUsd` (`"0"` when it is free), the status `new` and `retryOfOrderId`. The client gets its number and fee on WhatsApp.

Only for a `failed` order of a client who may order (else 409), and only once: 409 `ALREADY_RETRIED`. When the second
try fails too, retry the second order. The failed order does not change; `GET /api/orders/:id` gives `retriedAsOrderId`.

## POST /api/orders/:id/take-back

Body: `{ "seen": { ... } }`, as above. Allowed from `assigned` and `picked_up`: the order is `new` again and the
rider's link stops working. It is its own endpoint so that a late "client agreed" (also `new`) can never do it.

## Answer of /price, /status and /take-back

```json
{ "order": { "id": 152, "status": "quote", "priceUsd": "6.50" }, "clientTold": true }
```

After `assigned`:

```json
{
  "order": { "id": 152, "status": "assigned", "riderPayUsd": "2.40" },
  "clientTold": true,
  "riderLink": { "url": "https://.../r/Xy...", "rider": { "id": 4, "name": "Hassan", "phone": "96170000000" } }
}
```

`clientTold`: `true` = WhatsApp accepted the message, `false` = it was not sent (call the client),
`null` = there was nothing to send. WhatsApp refuses our message when the client has not written for 24 hours.

## Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION` | A field is missing or wrong |
| 400 | `PRICE_NEEDED` | The fee is not automatic and `priceUsd` was not sent |
| 404 | `NOT_FOUND` | No such order, client, address, zone, area or rider |
| 409 | `CONFLICT` | The order's status does not allow it, or the rider is stopped |
| 409 | `ORDER_CHANGED` | The order is not as `seen` says any more (status, rider or fee): load it again |
