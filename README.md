# paystack-mpesa-kit

![The demo checkout after an M-Pesa payment: payment received, the same webhook sent again answers duplicate, and the latest orders with their dates and statuses](docs/screenshot.png)

A small, production shaped reference for taking M-Pesa and card payments in Kenya through Paystack, on plain Node with zero dependencies. For developers building their first paid feature for a Kenyan business, and for anyone reviewing one.

**Live demo: [paystack-mpesa-kit.vercel.app](https://paystack-mpesa-kit.vercel.app)** (sandbox mode: type any phone number and answer the M-Pesa prompt on the sandbox phone, or pay by card and pick approve, decline or pay half. Watch the signed webhook land, then try to pay the order twice. No money moves.)

## Why I built this

I build payment flows for Kenyan clients: tickets, donations, course fees. Most of the bugs I have fixed were not in the happy path. A price taken from the browser. A webhook that trusted its own payload. A receipt sent three times because the webhook, the return page and a retry all marked the same order paid. A callback URL that sent payers back to localhost.

None of these need a framework to fix. They need a few hundred lines of careful code in the right order. This repo is those lines, with tests, so I can point to one place and say "do it like this".

## Quick start

```sh
git clone https://github.com/bytemel/paystack-mpesa-kit.git
cd paystack-mpesa-kit
cp .env.example .env      # put your sk_test_ key in it
npm start                 # node --env-file=.env server.js (Node 20.6 or newer)
# open http://localhost:3000
npm test                  # node --test, no network needed
```

Paystack cannot reach `localhost`, so webhooks do not arrive locally. The return page still confirms the payment by calling `/verify`. To test webhooks, expose the server with a tunnel (for example `cloudflared tunnel --url http://localhost:3000`) and set that URL in the Paystack dashboard.

## How it works

```
browser            server.js                          Paystack
  | POST /pay {item, qty, email, phone?}                 |
  |------------->| price from CATALOG, new reference     |
  |              | save order "pending"                  |
  |              | with phone: POST /charge (M-Pesa) --->|---> prompt on the payer's phone
  |              | without: POST /transaction/initialize>|
  |<-------------| { mpesa: true } or authorization_url  |
  |------------------- pays with M-Pesa or card -------->|
  |              |<-- POST /webhooks/paystack (signed) --|
  |              | check signature, GET /transaction/verify/:ref
  |              | amount and currency match? mark paid once
  |<------------------ redirect to SITE_URL/?reference=..|
  | GET /verify/:reference                               |
  |------------->| already paid? say so. Pending? ask Paystack.
```

| Route | What it does |
|---|---|
| `POST /pay` | Body `{ item, quantity, email }`, plus `phone` for M-Pesa. Looks up the price on the server, creates a reference and saves a pending order. With a phone number it checks it is a Kenyan mobile number, then calls `POST https://api.paystack.co/charge` with `mobile_money: { phone: "+2547...", provider: "mpesa" }` so the M-Pesa prompt goes straight to that phone, and returns `{ mpesa: true, reference }`; the page then polls `/verify` for up to 90 seconds and offers to send the prompt again. Without a phone it calls `POST https://api.paystack.co/transaction/initialize` with `currency: "KES"`, the amount in cents, `channels: ["mobile_money", "card"]` and `callback_url`, and returns `authorization_url`. |
| `GET /verify/:reference` | Checks the reference shape, finds the order, and if it is still pending calls `GET https://api.paystack.co/transaction/verify/:reference`. Answers with one status word: `paid`, `pending`, `failed`, `review` or `unknown`. |
| `POST /webhooks/paystack` | Reads the raw body, checks `x-paystack-signature` (HMAC SHA512 of the raw body, keyed with your secret key) with `timingSafeEqual`, ignores every event except `charge.success`, then verifies by API and settles the order. |
| `GET /catalog` | Item names and display prices for the checkout page. |
| `GET /` | The checkout page in `public/`. |

Files: `server.js` (routes and the `settle` function), `lib/paystack.js` (the three API calls), `lib/signature.js`, `lib/money.js`, `lib/store.js` (in-memory store), `public/` (the page).

## Why each safety step matters

- **Never trust the client amount.** The browser sends an item id and a quantity. The server reads the price from `CATALOG` and ignores any `amount` field. Otherwise anyone with dev tools can pay KES 1 for a KES 25,000 ticket.
- **The server makes the reference.** It has 8 random bytes in it, so nobody can guess another buyer's reference and look up their order. Paystack only allows letters, numbers and `-`, `.`, `=` in references.
- **Amounts are in the lowest unit.** Paystack wants KES in cents: KES 1,500 is `150000`. `lib/money.js` converts from the string so floating point never turns 4.35 into 434.99999.
- **Check the signature on the raw bytes.** Parse first and re-serialise, and the HMAC no longer matches. Compare with `crypto.timingSafeEqual` after a length check so the comparison time does not leak the expected value.
- **Verify server side, even after a valid signature.** The signature proves Paystack sent the event. Calling `/transaction/verify` means you act on Paystack's current record, and the same code path serves the return page. Then check that `status` is `success`, the `currency` is `KES` and the `amount` equals what the order expects. A mismatch moves the order to `review` and logs an alert: money moved, but not the money you asked for, so a person should look.
- **Webhook before redirect.** A payer can close the tab after approving the M-Pesa prompt and never come back to your site. The webhook is the record that counts. The return page is a convenience that also checks, and it polls for about 30 seconds because the webhook can lag.
- **Settle once.** `store.transition(reference, "paid")` only changes an order that is still `pending`, and only the call that changed it runs `onPaid`. Duplicate webhooks, retries and the return page can all race; the receipt goes out once.
- **Answer webhooks honestly.** Unknown events and unknown references get a 200 so Paystack stops retrying. If Paystack itself cannot be reached during verify, the webhook answers 500 so Paystack tries again later.
- **Secrets only from the environment.** `PAYSTACK_SECRET_KEY` is read from `process.env`. The server prints whether it is in test or live mode, never the key. Tests assert the key does not appear in logs or responses.
- **Small bodies.** `/pay` accepts 16 KB, the webhook 1 MB. Security headers and a strict Content Security Policy go on every page.

## Kenyan specifics

- **Currency:** `KES`, amounts in cents.
- **M-Pesa:** with `channels` including `mobile_money`, Paystack's checkout page offers M-Pesa to Kenyan accounts. The payer types their number and approves an STK prompt on their phone. M-Pesa must be switched on for your Paystack business; ask Paystack support if it does not show.
- **Card:** card payments for Kenyan businesses need separate activation by Paystack. Until it is on, a `channels: ["card"]` request fails with a "no active channel" style error. This kit sends both channels, so the payer still gets M-Pesa.
- **Skipping the Paystack page:** the checkout asks for the M-Pesa number on your own page and sends the prompt with `POST /charge` and `mobile_money: { phone, provider: "mpesa" }`. Paystack's docs give the phone with the country code, for example `+254722000000`; `mpesaPhone()` in `server.js` turns `07...`, `01...`, `7...` and `254...` into that form and refuses anything else before Paystack is called. The charge answers at once and the result arrives by webhook, so the order settles exactly as a card payment does. Each prompt is a new charge with a new reference: mobile money authorizations cannot be reused.
- **Phone numbers:** the kit does not store the phone. If you do, store the normalised form.

## Swapping the store for Supabase or Postgres

The store has three methods: `create`, `get` and `transition`. Here is the table and the three queries a Postgres version needs.

```sql
create table if not exists orders (
  reference   text primary key,
  email       text not null,
  item        text not null,
  quantity    integer not null check (quantity between 1 and 10),
  amount      bigint not null check (amount > 0),
  currency    text not null default 'KES',
  status      text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'review')),
  channel     text,
  paystack_id bigint,
  note        text,
  paid_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz
);

insert into orders (reference, email, item, quantity, amount, currency)
values ($1, $2, $3, $4, $5, $6);

select * from orders where reference = $1;

update orders
set status = $2, channel = $3, paystack_id = $4, paid_at = $5, note = $6, updated_at = now()
where reference = $1 and status = 'pending'
returning *;
```

`transition` returns `{ changed: true }` only when the `update` returned a row. That `where status = 'pending'` is the whole idempotency story: the database decides which call won. On Supabase, enable RLS on `orders` with no public policies, and call it only from the server with the service role key.

## The live demo (sandbox mode)

The demo runs this exact code on Vercel with [Neon](https://neon.tech) Postgres as the store, and no Paystack account. `lib/sandbox.js` answers the Paystack calls the kit makes (`/charge`, `/transaction/initialize` and `/transaction/verify`) and is passed in as `fetch`, so nothing in `server.js` knows it is a demo.

- With a phone number, a **sandbox phone** appears under "Check your phone": approve or decline the prompt there.
- For card, `public/sandbox.html` stands in for Paystack's checkout page. Pick M-Pesa or card, then approve, decline, or pay half. If the shop does not answer in 20 seconds the page says so and offers Try again; a payment is still never counted twice.
- On approve, the sandbox signs a `charge.success` event with HMAC SHA512, the way Paystack does, and posts it to `/webhooks/paystack`. The kit checks the signature, verifies by API and settles the order. The page shows the shop's real answer.
- Latest orders show the date and time in Nairobi time.
- After a payment you can send the same webhook again (`duplicate: true`, `onPaid` does not run twice) or one with a forged signature (`401`).
- Pay half and the order goes to `review`, never `paid`.
- `lib/store-postgres.js` is the Postgres store: `transition()` is one `UPDATE ... WHERE status = 'pending'`, so the database lets exactly one caller move an order. `api/kit.js` wires it all for Vercel.

Run your own demo: import the repo on Vercel, add Neon from the Marketplace (it sets `DATABASE_URL`), deploy. Set `PAYSTACK_SECRET_KEY` to an `sk_test_` key and the same deployment talks to real Paystack test mode instead; the sandbox routes then return 404. `@neondatabase/serverless` is a dev dependency used only by `api/kit.js`: the kit itself still has no dependencies.

## Going live

1. Finish Paystack business verification (registration certificate, KRA PIN, bank account, a director's ID). Ask Paystack to switch on M-Pesa and card.
2. Run one M-Pesa and one card payment end to end on `sk_test_`.
3. In the dashboard, set the webhook URL to `https://<your domain>/webhooks/paystack`. Use the final domain: if your site redirects to `www`, use the `www` address.
4. Set `SITE_URL` to the public HTTPS address. If it is wrong, payers are sent back to the wrong place after paying.
5. Replace the memory store (orders vanish on restart) and fill in `onPaid` with your receipt email.
6. Switch to `sk_live_` and restart. The startup line says `LIVE: real money`.
7. Make one small real payment, check it lands as paid, and refund it from the dashboard.

Paystack publishes the IP addresses its webhooks come from. Allow-listing them is an optional extra layer; check their docs for the current list rather than copying one from here.

## Limits

- The memory store loses orders on restart. It is there so the kit runs with nothing installed.
- No rate limiting in `server.js` (the Vercel demo limits `/pay` per IP). Put it at your proxy or platform before `/pay` goes public. With a phone number, `/pay` sends an M-Pesa prompt to any Kenyan number, so limit by IP and by phone too, or strangers can use your shop to spam prompts.
- One product per order. Carts, subscriptions, refunds and split payments are out of scope.
- Only `charge.success` is handled. Paystack sends other events (refunds, subscriptions, transfers) that a fuller system would want.
- Paystack transaction statuses other than `success`, `failed` and `reversed` (for example `abandoned`) are left as pending here, because the payer may still finish. A nightly job that re-verifies old pending orders is a good next step.
- Paystack's API changes over time. The endpoints and the signature scheme here match their docs as of October 2026; check them before you go live.

## License

MIT. Copyright 2026 Timothy Mwangi.
