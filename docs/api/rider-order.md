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
| `{ "status": "delivered", "collectedUsd": "20", "collectedLbp": 900000, "location": { ... } }` (amounts optional) + a photo | `picked_up` |
| `{ "status": "failed", "failReason": "Nobody answered", "location": { ... } }` + a photo | `picked_up` |

### The proof: a photo and the location

`delivered` and `failed` need both, on every order. They are sent as `multipart/form-data`:

| Part | What it is |
|---|---|
| `step` | The JSON above, as a text |
| `photo` | The photo, a JPEG of 5 MB at most |

```json
{ "lat": 33.8869, "lng": 35.5203, "accuracyM": 12, "deviceTime": "2026-12-30T14:05:00.000Z" }
```

- `lat` and `lng` are required: where the phone was when the photo was taken. `accuracyM` and `deviceTime` are optional.
- The time of the proof is our server's clock. The phone's clock (`deviceTime`) is only kept next to it.
- The page opens the camera itself and offers no way to pick a file. The server can't tell a live photo from an old one:
  it checks only that a JPEG arrived.
- Browsers give the camera and the location only to an `https` page (or `localhost`).
- The order is finished only after the photo is saved. When the upload fails, the order stays `picked_up` and the page
  keeps the photo, so the rider sends it again when the signal is back. Closing or reloading the page loses the photo.
- Camera or GPS broken, no internet: the rider calls our staff, who finish the order and write why there is no photo.

`delivered` and `failed` finish the order and stop the link. A rider can't cancel or give the order back:
they call our staff.

## Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION` | The body is wrong, or the location is missing |
| 400 | `PHOTO_NEEDED` | The last step came without a photo |
| 400 | `PHOTO_NOT_VALID`, `PHOTO_TOO_BIG` | The photo is not a JPEG, or is over 5 MB |
| 404 | `NOT_FOUND` | No link has this token |
| 409 | `CONFLICT` | The step is not allowed now, the rider tapped twice, or our staff changed the order meanwhile |
| 410 | `ORDER_FINISHED` | The order was delivered or failed |
| 410 | `LINK_STOPPED` | Cancelled, taken back, given to another rider, or replaced by a new link |
