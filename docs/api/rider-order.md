# Rider order API contract (the rider's page)

The rider opens `/r/<token>`, the private link our staff get when they give an order to a rider
(see [orders.md](orders.md#giving-an-order-to-a-rider)). There is no login: the token opens only that one order.

| Method | URL | Purpose | Success |
|---|---|---|---|
| GET | `/api/rider-orders/:token` | The order, as the rider may see it | 200 |
| POST | `/api/rider-orders/:token/status` | The rider's next step | 200 |

Both answer with the order as it is now. Answers are never cached (`Cache-Control: no-store`).

```json
{
  "orderId": 152, "language": "ar", "status": "assigned", "service": "package",
  "pickup": { "lat": 33.8959, "lng": 35.4786, "zone": "HAMRA", "areaName": "Hamra", "building": "...",
    "floor": null, "apartment": null, "landmark": null, "details": null },
  "dropoff": { "...": "same fields" },
  "size": "S", "items": null, "notes": null,
  "clientName": "Rana", "clientPhone": "96170123456", "recipientName": null, "recipientPhone": null,
  "priceUsd": "3.00", "codUsd": "20.00", "codLbp": null
}
```

- `language` is the rider's language: the page is shown in it.
- `priceUsd` is the delivery fee. `codUsd` / `codLbp` are the cash to collect for the goods.
- The rider's pay and the order's history are never sent.

## POST /api/rider-orders/:token/status

| Body | Allowed from |
|---|---|
| `{ "status": "picked_up" }` | `assigned` |
| `{ "status": "delivered", "collectedUsd": "20", "collectedLbp": 900000 }` (amounts optional) | `picked_up` |
| `{ "status": "failed", "failReason": "Nobody answered" }` | `picked_up` |

`delivered` and `failed` finish the order and stop the link. A rider can't cancel or give the order back:
they call our staff.

## Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION` | The body is wrong |
| 404 | `NOT_FOUND` | No link has this token |
| 409 | `CONFLICT` | The step is not allowed now, the rider tapped twice, or our staff changed the order meanwhile |
| 410 | `ORDER_FINISHED` | The order was delivered or failed |
| 410 | `LINK_STOPPED` | Cancelled, taken back, given to another rider, or replaced by a new link |
