# Delivery Platform Leb

A delivery service for Lebanon. Clients order on WhatsApp, our staff give each order to a rider, and the rider
delivers it from a private link on their phone.

There are two services: **send a package**, and **buy & bring** (the rider buys something and brings it).

## Who uses what

| Who | Where | How they get in |
|---|---|---|
| Client | WhatsApp, then the order form `/o/<token>` | A private link the bot sends, no account |
| Dispatcher | `/dispatch`: the order board | Email and password |
| Admin | `/dispatch`, `/dispatch/riders` to manage riders, and `/dispatch/prices` to change the delivery fees | Email and password |
| Rider | `/r/<token>`: one order | A private link our staff send, no account |

`/` goes to `/dispatch`.

## Run it on your computer

You need Node.js 20.9 or newer, and Docker.

1. Install the packages:

   ```bash
   npm install
   ```

2. Make a `.env` file with the variables [below](#environment-variables).

3. Start the database (PostgreSQL with PostGIS, on port 5433):

   ```bash
   docker compose up -d
   ```

4. Create the tables, then the Prisma client:

   ```bash
   npx prisma migrate deploy
   npx prisma generate
   ```

5. Make the first admin. It asks for a name, an email and a password:

   ```bash
   npm run create-admin
   ```

6. Start the app, and sign in at http://localhost:3000:

   ```bash
   npm run dev
   ```

To add the delivery zones A–E and their prices, run `npm run setup-zones`. The borders are only a sketch for now.

To fill the board with example orders, see [docs/demo-orders.md](docs/demo-orders.md).

## Environment variables

They go in `.env`, which is never committed.

| Variable | What it is |
|---|---|
| `DATABASE_URL` | The database. For the one in `docker-compose.yml`: `postgresql://postgres:localpassword@localhost:5433/delivery-platform-leb` |
| `BETTER_AUTH_SECRET` | Signs the login cookie. A long random string, different on each server |
| `APP_URL` | The public address of the app, used in the links we send. Locally: `http://localhost:3000` |
| `WHATSAPP_ACCESS_TOKEN` | Token of the Meta app |
| `WHATSAPP_PHONE_NUMBER_ID` | Id of our WhatsApp number (not the number itself) |
| `WHATSAPP_APP_SECRET` | Checks that a webhook call really comes from Meta |
| `WHATSAPP_VERIFY_TOKEN` | Any string you choose, typed again in Meta's webhook setup |
| `PROOF_DIR` | Optional: the folder of the riders' photos. Default: `storage/proofs`. On a server, it must be on a disk that survives a new deploy (a Railway volume), or the photos are lost |
| `WHATSAPP_API_VERSION` | Optional: the version of Meta's API |

The app runs without the WhatsApp variables, but then no message is sent or received.

To make a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the app for development |
| `npm run build` | Builds it for production |
| `npm start` | Starts the built app |
| `npm run lint` | Checks the code style |
| `npm test` | Runs the tests. They need the local database, and refuse any other |
| `npm run chat` | Starts the app with a pretend WhatsApp at http://localhost:4000, to try the bot by hand. Stop `npm run dev` first |
| `npm run create-admin` | Makes an admin, or gives an existing user a new password |
| `npm run setup-zones` | Adds the zones A–E and the proposal's prices to a local database. Keeps what is already there |

## How the code is organised

A request goes through one layer at a time:

```
src/app/api/     the URL only
src/routes/      who is asking, and are they allowed
src/services/    checks the input and applies the rules
src/repository/  reads and writes the database
```

| Folder | What is in it |
|---|---|
| `src/app/` | The pages, and the API's URLs |
| `src/types/` | The Zod schemas (what the API accepts) and the types |
| `src/exceptions/` | The errors, and how they become an HTTP answer |
| `src/lib/` | Shared tools: database, login, phone numbers, WhatsApp |
| `src/prisma/` | The database schema and its migrations |
| `src/scripts/` | Scripts to run by hand |
| `src/tests/` | The tests |

## An order's life

```
quote -> new -> assigned -> picked_up -> delivered or failed
```

It can be cancelled at any step before the end, and taken back from its rider (it is `new` again). The full rules
are in [src/types/order-type.ts](src/types/order-type.ts).

To finish an order, the rider must take a photo on the spot, and it is saved with the time and the phone's location. Our
staff can finish it without a photo only by writing why. To try the camera from a phone, `APP_URL` must be `https`
(a tunnel): browsers refuse the camera and the location on a plain `http` address.

## API docs

- [Orders](docs/api/orders.md)
- [Riders](docs/api/riders.md)
- [Zone prices](docs/api/zone-prices.md)
- [The client's order form](docs/api/order-form.md)
- [The rider's page](docs/api/rider-order.md)

## Not done yet

- The borders of the delivery zones are a sketch: they must be confirmed before the prices are used for real clients.
- WhatsApp is built and tested with signed test messages (`src/tests/whatsapp-order.test.ts`), but not with a real number:
  we are waiting for Meta's approval.
- A client with a WhatsApp username may reach us without a phone number (Meta sends a user id instead). The bot refuses
  such a message for now.
- The database already has tables for businesses, shifts and Telegram. Nothing uses them yet.
