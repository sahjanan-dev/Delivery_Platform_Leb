# Orders API contract (staff)

For ADMIN and DISPATCHER only (401 when not signed in, 403 for a BUSINESS user).

| Method | URL | Purpose | Success |
|---|---|---|---|
| GET | `/api/orders` | List, newest first | 200 |
| POST | `/api/orders` | Type in an order for a client | 201 |
| GET | `/api/orders/:id` | One order with its history (`events`) | 200 |
| PATCH | `/api/orders/:id` | Change the details | 200 |
| POST | `/api/orders/:id/price` | Set the fee of a quote and send it to the client | 200 |
| POST | `/api/orders/:id/status` | Move the order: confirm, give to a rider, picked up, delivered, failed, cancel | 200 |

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
{ "priceUsd": "6.50" }
```

Only for a `quote` (else 409). The client gets the price on WhatsApp with **Confirm** and **No, thanks**.

- Sending the same price again sends the message again.
- The Confirm button holds the price it was sent with. If the price changed since, tapping the old button confirms
  nothing: the client gets the new price to confirm.

## POST /api/orders/:id/status

| Body | Allowed from | Effect |
|---|---|---|
| `{ "status": "new" }` | `quote` with a price | Confirms for the client (they said yes by phone) |
| `{ "status": "new" }` | `assigned`, `picked_up` | Takes it back from the rider. Their link stops working |
| `{ "status": "assigned", "riderId": 4 }` | `new`, `assigned`, `picked_up` | Gives it to a rider and answers with their link (see below) |
| `{ "status": "picked_up" }` | `assigned` | The rider has the goods |
| `{ "status": "delivered", "collectedUsd": "20", "collectedLbp": 900000 }` | `picked_up` | Delivered. Both amounts optional: the cash the rider collected |
| `{ "status": "failed", "failReason": "..." }` | `picked_up` | Could not deliver |
| `{ "status": "cancelled", "cancelReason": "...", "cancelNote": "..." }` | `quote`, `new`, `assigned`, `picked_up` | Cancels and tells the client. A rider's link stops working |

`cancelReason`: `client_asked`, `client_unreachable`, `duplicate`, `wrong_details`, `no_rider`, `client_declined`,
`other` (then `cancelNote` is required).

### Giving an order to a rider

- The rider must be active (else 409).
- The rider's pay is copied into the order: `riderPayPercent` (their percent now) and `riderPayUsd` (that share of the
  fee, to the cent). Changing the rider's percent later never changes this order. Changing the order's fee does.
- The answer has `riderLink`, the rider's private page for this order ([rider-order.md](rider-order.md)). **It is shown only this once.** Send it to the
  rider. Lost it? Give the order to the same rider again: that makes a new link and stops the old one.
- Giving it to another rider stops the previous rider's link. A picked up order given to another rider is
  `assigned` again: the new rider has to pick it up.
- `delivered` and `failed` stop the link too.

Our staff can do the rider's steps (`picked_up`, `delivered`, `failed`) when the rider calls.
The client is not told about the rider's steps yet: that comes once WhatsApp is tested for real.

## Answer of /price and /status

```json
{ "order": { "id": 152, "status": "quote", "priceUsd": "6.50" }, "clientTold": true }
```

After `assigned`:

```json
{ "order": { "id": 152, "status": "assigned", "riderPayUsd": "2.40" }, "clientTold": null, "riderLink": "https://.../r/Xy..." }
```

`clientTold`: `true` = WhatsApp accepted the message, `false` = it was not sent (call the client),
`null` = there was nothing to send. WhatsApp refuses our message when the client has not written for 24 hours.

## Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION` | A field is missing or wrong |
| 400 | `PRICE_NEEDED` | The fee is not automatic and `priceUsd` was not sent |
| 404 | `NOT_FOUND` | No such order, client, address, zone, area or rider |
| 409 | `CONFLICT` | The order's status does not allow it, the rider is stopped, or someone changed it meanwhile |
