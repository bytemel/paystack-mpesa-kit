import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createApp, mpesaPhone } from "../server.js";
import { createMemoryStore } from "../lib/store.js";
import { signPayload } from "../lib/signature.js";

const KEY = "sk_test_kit_key_for_tests_only";
let server, base, store, calls, paid, logs, paystackTx, chargeReply;

// A fake Paystack. It records every call and never touches the network.
function fakeFetch(url, init = {}) {
  calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
  const reply = (status, json) => Promise.resolve(new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } }));
  if (url.endsWith("/transaction/initialize")) {
    const { reference } = JSON.parse(init.body);
    return reply(200, { status: true, message: "Authorization URL created", data: { authorization_url: `https://checkout.paystack.com/${reference}`, access_code: "x", reference } });
  }
  if (url.endsWith("/charge")) {
    const { reference } = JSON.parse(init.body);
    return reply(200, { status: true, message: "Charge attempted", data: { reference, status: "pay_offline", display_text: "Please complete authorization process on your mobile phone", ...chargeReply } });
  }
  const m = url.match(/\/transaction\/verify\/(.+)$/);
  if (m) {
    if (paystackTx === "down") return Promise.reject(new TypeError("fetch failed"));
    return reply(200, { status: true, message: "Verification successful", data: { reference: decodeURIComponent(m[1]), ...paystackTx } });
  }
  return reply(404, { status: false, message: "not found" });
}

beforeEach(async () => {
  calls = []; paid = []; logs = []; chargeReply = {};
  store = createMemoryStore();
  paystackTx = { id: 1, status: "success", amount: 300000, currency: "KES", channel: "mobile_money", paid_at: "2026-10-21T08:00:00.000Z" };
  server = createApp({ secretKey: KEY, siteUrl: "https://shop.example.co.ke", fetch: fakeFetch, store, onPaid: async (o) => { paid.push(o.reference); }, log: (m) => logs.push(m) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => new Promise((r) => server.close(r)));

const post = (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const startOrder = async (extra = {}) => (await post("/pay", { item: "mentorship-hour", quantity: 2, email: "Akinyi@Example.com", ...extra })).json();
const webhook = (payload, sig) => {
  const raw = JSON.stringify(payload);
  return post("/webhooks/paystack", raw, { "x-paystack-signature": sig ?? signPayload(raw, KEY) });
};
const chargeSuccess = (reference) => ({ event: "charge.success", data: { reference, status: "success", amount: 300000, currency: "KES" } });

test("POST /pay initialises a KES transaction with a server price and a server reference", async () => {
  const out = await startOrder();
  assert.equal(out.ok, true);
  assert.match(out.reference, /^ORD-[a-z0-9]+-[a-f0-9]{16}$/);
  assert.equal(out.authorization_url, `https://checkout.paystack.com/${out.reference}`);
  const [call] = calls;
  assert.equal(call.url, "https://api.paystack.co/transaction/initialize");
  assert.equal(call.method, "POST");
  assert.equal(call.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(call.body.channels, ["mobile_money", "card"]);
  assert.equal(call.body.currency, "KES");
  assert.equal(call.body.amount, 300000); // 2 x KES 1,500 in cents
  assert.equal(call.body.email, "akinyi@example.com");
  assert.equal(call.body.callback_url, "https://shop.example.co.ke/");
  assert.equal((await store.get(out.reference)).status, "pending");
});

test("the amount and reference sent by the browser are ignored", async () => {
  const out = await startOrder({ amount: 1, reference: "ORD-mine-0000000000000000" });
  assert.equal(calls[0].body.amount, 300000);
  assert.notEqual(out.reference, "ORD-mine-0000000000000000");
});

test("bad input is refused before Paystack is called", async () => {
  for (const body of [{ item: "free-stuff", email: "a@b.co" }, { item: "mentorship-hour", email: "nope" }, { item: "mentorship-hour", quantity: 0, email: "a@b.co" }, { item: "mentorship-hour", quantity: 1.5, email: "a@b.co" }, { item: "__proto__", email: "a@b.co" }]) {
    const res = await post("/pay", body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal((await post("/pay", "not json")).status, 400);
  assert.equal(calls.length, 0);
});

test("a webhook with a bad signature is rejected and changes nothing", async () => {
  const { reference } = await startOrder();
  const res = await webhook(chargeSuccess(reference), "0".repeat(128));
  assert.equal(res.status, 401);
  assert.equal((await store.get(reference)).status, "pending");
  assert.deepEqual(paid, []);
});

test("a signed charge.success marks the order paid after verifying with Paystack", async () => {
  const { reference } = await startOrder();
  const res = await webhook(chargeSuccess(reference));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "paid");
  assert.ok(calls.some((c) => c.url === `https://api.paystack.co/transaction/verify/${reference}` && c.method === "GET"));
  const order = await store.get(reference);
  assert.equal(order.status, "paid");
  assert.equal(order.channel, "mobile_money");
  assert.deepEqual(paid, [reference]);
});

test("the same webhook delivered twice, and the return page, run onPaid once", async () => {
  const { reference } = await startOrder();
  await Promise.all([webhook(chargeSuccess(reference)), webhook(chargeSuccess(reference))]);
  const again = await (await webhook(chargeSuccess(reference))).json();
  assert.equal(again.duplicate, true);
  const page = await (await fetch(`${base}/verify/${reference}`)).json();
  assert.equal(page.status, "paid");
  assert.deepEqual(paid, [reference]);
});

test("a paid amount that does not match the order goes to review, not paid", async () => {
  const { reference } = await startOrder();
  paystackTx.amount = 100; // KES 1.00
  const res = await (await webhook(chargeSuccess(reference))).json();
  assert.equal(res.status, "review");
  assert.equal((await store.get(reference)).status, "review");
  assert.deepEqual(paid, []);
  assert.ok(logs.some((l) => l.startsWith(`ALERT ${reference}`)));
});

test("a different currency is not accepted as payment", async () => {
  const { reference } = await startOrder();
  paystackTx.currency = "NGN";
  assert.equal((await (await webhook(chargeSuccess(reference))).json()).status, "review");
});

test("unknown events and unknown references are acknowledged and ignored", async () => {
  const a = await (await webhook({ event: "transfer.success", data: {} })).json();
  assert.equal(a.ignored, "transfer.success");
  const b = await (await webhook(chargeSuccess("ORD-zzzzzz-0123456789abcdef"))).json();
  assert.equal(b.ignored, "unknown reference");
  assert.deepEqual(paid, []);
});

test("if Paystack cannot be reached the webhook answers 500 so Paystack retries", async () => {
  const { reference } = await startOrder();
  paystackTx = "down";
  assert.equal((await webhook(chargeSuccess(reference))).status, 500);
  assert.equal((await store.get(reference)).status, "pending");
});

test("GET /verify/:reference checks the shape, then asks Paystack while pending", async () => {
  assert.equal((await fetch(`${base}/verify/not-a-reference`)).status, 400);
  assert.equal((await fetch(`${base}/verify/ORD-zzzzzz-0123456789abcdef`)).status, 404);
  const { reference } = await startOrder();
  paystackTx.status = "abandoned";
  assert.equal((await (await fetch(`${base}/verify/${reference}`)).json()).status, "pending");
  paystackTx.status = "failed";
  assert.equal((await (await fetch(`${base}/verify/${reference}`)).json()).status, "failed");
  assert.deepEqual(paid, []);
});

test("without a secret key the payment routes say so plainly", async () => {
  const bare = createApp({ secretKey: "", fetch: fakeFetch, log: () => {} });
  await new Promise((r) => bare.listen(0, "127.0.0.1", r));
  const res = await fetch(`http://127.0.0.1:${bare.address().port}/pay`, { method: "POST", body: "{}" });
  assert.equal(res.status, 503);
  assert.match((await res.json()).message, /PAYSTACK_SECRET_KEY/);
  await new Promise((r) => bare.close(r));
});

test("the secret key never appears in logs or responses", async () => {
  const { reference } = await startOrder();
  paystackTx.amount = 1;
  const res = await webhook(chargeSuccess(reference));
  assert.ok(!JSON.stringify(await res.json()).includes(KEY));
  assert.ok(!logs.join("\n").includes(KEY));
});

test("the checkout page is served with security headers", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await fetch(`${base}/../server.js`)).status, 404);
  for (const [path, type] of [["/app.css", /text\/css/], ["/site.js", /javascript/], ["/fonts/Geist-Variable.woff2", /font\/woff2/], ["/apple-touch-icon.png", /image\/png/]]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get("content-type"), type, path);
  }
  const missing = await fetch(`${base}/no-such-page`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /Go to the checkout/);
  assert.match(missing.headers.get("content-security-policy"), /default-src 'self'/);
  const catalog = await (await fetch(`${base}/catalog`)).json();
  assert.deepEqual(catalog[0], { id: "mentorship-hour", name: "One hour mentorship session", price: "KES 1,500.00" });
});

test("with a phone number, /pay sends the M-Pesa prompt through the charge endpoint at the server price", async () => {
  const out = await (await post("/pay", { item: "mentorship-hour", quantity: 2, email: "a@example.com", phone: "0712 345 678", amount: 1 })).json();
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.mpesa, true);
  assert.equal(out.authorization_url, undefined);
  const [call] = calls;
  assert.equal(call.url, "https://api.paystack.co/charge");
  assert.equal(call.body.amount, 300000, "the browser's amount is ignored");
  assert.equal(call.body.currency, "KES");
  assert.deepEqual(call.body.mobile_money, { phone: "+254712345678", provider: "mpesa" });
  assert.equal(call.body.reference, out.reference);
  assert.equal((await store.get(out.reference)).status, "pending", "pending until the webhook or verify says paid");
});

test("a bad phone number is refused before Paystack is called, and a refused charge fails the order", async () => {
  const bad = await post("/pay", { item: "mentorship-hour", email: "a@example.com", phone: "0812 345 678" });
  assert.equal(bad.status, 400);
  assert.equal(calls.length, 0);
  for (const p of ["+255712345678", "07123456", "call me"]) assert.equal((await post("/pay", { item: "mentorship-hour", email: "a@example.com", phone: p })).status, 400);
  assert.equal(calls.length, 0);
  chargeReply = { status: "failed" };
  const refused = await post("/pay", { item: "mentorship-hour", email: "a@example.com", phone: "0712345678" });
  assert.equal(refused.status, 402);
  const ref = calls[0].body.reference;
  assert.equal((await store.get(ref)).status, "failed");
});

test("mpesaPhone accepts the usual Kenyan shapes and nothing else", () => {
  for (const p of ["0712345678", "0712 345 678", "254712345678", "+254 712 345 678", "712345678", "0112345678"]) assert.match(mpesaPhone(p), /^\+254[17]\d{8}$/, p);
  for (const p of ["", "0812345678", "+255712345678", "071234567", "07123456789", "abc"]) assert.equal(mpesaPhone(p), null, p);
});
