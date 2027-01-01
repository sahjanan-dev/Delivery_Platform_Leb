# Zone prices API contract (staff)

The delivery fee of a package, from a pickup zone to a drop-off zone. 401 when not signed in.

| Method | URL | Who | Purpose | Success |
|---|---|---|---|---|
| GET | `/api/zone-prices` | Any signed-in user | List. Filters: `fromZone`, `toZone`, `limit` (1–100, default 20), `offset` | 200 |
| POST | `/api/zone-prices` | ADMIN | Add the price of a trip | 201 |
| GET | `/api/zone-prices/:fromZone/:toZone` | Any signed-in user | One price | 200 |
| PATCH | `/api/zone-prices/:fromZone/:toZone` | ADMIN | Change a price | 200 |
| DELETE | `/api/zone-prices/:fromZone/:toZone` | ADMIN | Remove a price: our staff set the fee of this trip again | 204 |

Admins use it from the screen `/dispatch/prices`.

- The two directions are two prices: `A → B` can differ from `B → A`.
- An order keeps the fee it was made with. A new price counts only for the next orders.

## POST /api/zone-prices

```json
{ "fromZone": "A", "toZone": "B", "priceUsd": "4.00" }
```

## PATCH /api/zone-prices/:fromZone/:toZone

```json
{ "priceUsd": "4.50", "seen": { "priceUsd": "4.00" } }
```

`seen` is required: the price as the screen showed it. If another admin changed it meanwhile, nothing is saved
(409 `PRICE_CHANGED`).

## Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION` | A field is missing or wrong |
| 403 | `FORBIDDEN` | A change by someone who is not an admin |
| 404 | `NOT_FOUND` | No such zone, or no price for this trip |
| 409 | `UNIQUE_CONSTRAINT` | This trip already has a price: change it with PATCH |
| 409 | `PRICE_CHANGED` | The price was changed by someone else since you loaded it |
