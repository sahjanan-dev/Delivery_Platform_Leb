# OrderForm API contract

The client taps "Send a package" or "Buy & bring" on WhatsApp and gets a private link to a map page
(`/o/:token`). The page uses three endpoints: one to load the form, one to show the fee, one to submit it.

| Method | URL | Purpose | Success |
|---|---|---|---|
| GET | `/api/order-forms/:token` | Load the form | 200 |
| POST | `/api/order-forms/:token/price` | The fee between two pins, before sending | 200 |
| POST | `/api/order-forms/:token/submit` | Submit the form and get a price | 201 |

There is no endpoint to create a form: only the WhatsApp bot does that
(see [Creating the link](#creating-the-link-internal)).

## Access

No login. The token in the link is the key: whoever has the link can fill in that one form.

- The token is 32 random bytes in base64url (43 characters).
- The database stores only its SHA-256 hash (`order_forms.token_hash`), never the token.
- A link works **once** and expires after **3 hours**.
- Responses are sent with `Cache-Control: no-store`.

## GET /api/order-forms/:token

Changes nothing, so it can be called any number of times.

**200**

```json
{
  "service": "package",
  "language": "en",
  "clientName": "Rana",
  "expiresAt": "2026-12-10T12:02:00.000Z"
}
```

| Field | Type | Notes |
|---|---|---|
| `service` | `"package"` \| `"errand"` | `errand` is "Buy & bring" |
| `language` | `"ar"` \| `"en"` \| `"fr"` | Language of the page |
| `clientName` | string \| null | `name`, otherwise the WhatsApp profile name |
| `expiresAt` | ISO date | |

The client's phone number and id are never returned.

**Errors:** 403, 404, 410, 503 (see [Errors](#errors))

## POST /api/order-forms/:token/price

Saves nothing, so the page calls it each time a pin moves. It is not a GET, because the pins would be in the URL.

```json
{ "pickup": { "lat": 33.8969, "lng": 35.4822 }, "dropoff": { "lat": 33.8869, "lng": 35.5203 } }
```

**200** `{ "priceUsd": "3.00" }`, or `null` when our staff must set the fee (an errand, a pin outside our zones, or a
trip with no price). The fee is worked out again on submit, and that one counts.

**Errors:** 400, 403, 404, 410, 503

## POST /api/order-forms/:token/submit

### Request

```json
{
  "pickup": {
    "lat": 33.8969,
    "lng": 35.4822,
    "building": "Bliss Center",
    "floor": "2",
    "landmark": "Bliss St., facing AUB main gate"
  },
  "dropoff": {
    "lat": 33.8869,
    "lng": 35.5203,
    "details": "Sassine, next to the pharmacy"
  },
  "size": "S",
  "items": "Documents",
  "recipientName": "Karim",
  "recipientPhone": "70 123 456",
  "notes": "Call before arriving"
}
```

| Field | Type | `package` | `errand` | Rules |
|---|---|---|---|---|
| `pickup` | place | required | required | For an errand: the shop |
| `dropoff` | place | required | required | |
| `size` | `"S"` \| `"M"` \| `"L"` | required | optional | |
| `items` | string | optional | required | 1–500 characters. For an errand: what to buy |
| `recipientName` | string | optional | optional | 1–100 characters |
| `recipientPhone` | string | optional | optional | Saved as `96170123456` |
| `notes` | string | optional | optional | 1–500 characters |

**Place**

| Field | Type | Required | Rules |
|---|---|---|---|
| `lat` | number | without `details` | -90 to 90, with `lng` |
| `lng` | number | without `details` | -180 to 180, with `lat` |
| `building`, `floor`, `apartment`, `landmark` | string | no | 1–100 characters each |
| `details` | string | without a point | 1–500 characters. Directions, or the whole address of a client who can't use the map |

Any other field is refused (400). In particular the page never sends a price, a zone or a client id:
the server works them out.

### What the server does

1. Checks the token, then the body.
2. Finds the zone of each point (none when it is outside our zones), and the nearest area of each point (its name is shown to the client).
3. For a `package` between two zones, reads the fee in `zone_prices`. For an `errand`, a point outside our zones,
   an address in words (no point, so no zone) or a trip with no price, there is no fee yet: our staff set it (see [orders.md](orders.md)).
4. In **one transaction**:
   - marks the form as submitted, only if it is not submitted or expired yet;
   - creates the order with status `quote` and the fee (null when our staff must set it);
   - adds an order event: `fromStatus` null, `toStatus` `quote`, `actorType` `CUSTOMER`.
5. Sends the summary on WhatsApp with two buttons: **Confirm** (id `confirm_order:<orderId>:<price>`, the
   order becomes `new`) and **No, thanks** (id `decline_order:<orderId>`, it becomes `cancelled` with the reason `client_declined`).

   Without a fee it says instead that our team will send the price.

If step 1 fails, nothing is saved and the client can correct the form and submit again.
If two submits arrive together, one gets 201 and the other gets 410, so there is only ever one order.

### 201

```json
{
  "orderId": 152,
  "status": "quote",
  "service": "package",
  "size": "S",
  "pickupArea": "Hamra",
  "dropoffArea": "Achrafieh",
  "priceUsd": "3.00",
  "quoteSent": true
}
```

| Field | Type | Notes |
|---|---|---|
| `size` | string \| null | null when not sent |
| `pickupArea`, `dropoffArea` | string \| null | null when no area is found |
| `priceUsd` | string \| null | A string, as in `/api/zone-prices`. null: our staff will set the fee |
| `quoteSent` | boolean | `false`: the order is saved but the WhatsApp message failed |

What the page shows:

- `quoteSent: true` with a price: "Go back to WhatsApp and tap Confirm."
- `quoteSent: true` without a price: "Our team will send you the price on WhatsApp soon."
- `quoteSent: false`: "We saved your order but couldn't message you. Please write to us on WhatsApp."

**Errors:** 400, 403, 404, 410, 503

## Errors

Same shape as the rest of the API:

```json
{ "error": { "code": "FORM_EXPIRED", "message": "This link has expired." } }
```

| Status | Code | When | What the page does |
|---|---|---|---|
| 400 | `VALIDATION` | A field is missing or wrong (`error.details` lists them) | Mark the fields |
| 400 | `BAD_JSON` | The body is not JSON | General error |
| 403 | `FORBIDDEN` | The client is blocked, inactive or do-not-deliver | Ask to contact us |
| 404 | `NOT_FOUND` | No form has this token | "This link is not valid" |
| 410 | `FORM_EXPIRED` | The link is older than 3 hours | "Ask for a new link on WhatsApp" |
| 410 | `FORM_SUBMITTED` | The form was already sent | "You already sent this form" |
| 503 | `DATABASE_ERROR` | The database can't be reached | Let the client try again |

410 is new: it needs a `GoneException(message, code)` in `src/exceptions/`.

## Creating the link (internal)

Called by `whatsapp-service.ts`. It is not a URL.

```ts
OrderFormService.createLink(
  client: ClientSummary,
  service: "package" | "errand",
): Promise<{ url: string; expiresAt: Date }>
```

- `url` is `${APP_URL}/o/<token>` (`APP_URL` is a new variable in `.env`).
- `language` is the client's language, or `en` when we don't know it.
- The bot sends `url` with `sendLinkButton()`. The url is never saved: `wa_messages` gets the text without it.
