# Riders API contract (staff)

401 when not signed in, 403 for a BUSINESS user. Adding or changing a rider is for ADMIN only.

| Method | URL | Who | Purpose | Success |
|---|---|---|---|---|
| GET | `/api/riders` | ADMIN, DISPATCHER | List, active first, then by name | 200 |
| POST | `/api/riders` | ADMIN | Add a rider | 201 |
| GET | `/api/riders/:id` | ADMIN, DISPATCHER | One rider | 200 |
| PATCH | `/api/riders/:id` | ADMIN | Change a rider, stop them or bring them back | 200 |

Admins use it from the screen `/dispatch/riders`.

A rider is never deleted: their orders point to them. Stop them with `{ "active": false }`.
Giving an order to a rider is done on the order: see [orders.md](orders.md#post-apiordersidstatus).

## GET /api/riders

Filters, all optional: `active` (`true` / `false`), `search` (in the name and the phone number), `limit` (1–100,
default 20), `offset`.

Each rider has `openOrders`: how many orders they have right now (`assigned` or `picked_up`).

```json
{
  "data": [
    { "id": 4, "name": "Ali", "phone": "96170123456", "active": true, "language": "ar", "payPercent": 80,
      "createdAt": "2026-12-18T09:00:00.000Z", "openOrders": 2 }
  ],
  "pagination": { "limit": 20, "offset": 0, "total": 1 }
}
```

## POST /api/riders

```json
{ "name": "Ali", "phone": "70 123 456", "language": "ar", "payPercent": 80 }
```

- `phone` is saved as digits with the country code (`96170123456`). Write a foreign number with `+`.
- `language` (`ar`, `en`, `fr`) is the language of the rider's page. Default `ar`.
- `payPercent` (0–100) is the rider's share of each fee. Default 80. It is copied into an order when the order is
  given to the rider, so changing it later never changes past orders.

## PATCH /api/riders/:id

```json
{ "payPercent": 70, "seen": { "payPercent": 80 } }
```

Any of `name`, `phone`, `active`, `language`, `payPercent`. At least one.

`seen` is required: the old value of every field you change, as the API gave it. If another admin changed one of them
meanwhile, nothing is saved (409 `RIDER_CHANGED`). Two admins changing different fields do not block each other.

Stopping a rider does not take their open orders away: give those to another rider on the order board.

## Errors

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION` | A field is missing or wrong |
| 404 | `NOT_FOUND` | No such rider |
| 409 | `UNIQUE_CONSTRAINT` | Another rider has this phone number |
| 409 | `RIDER_CHANGED` | A field you change was changed by someone else since you loaded it |
