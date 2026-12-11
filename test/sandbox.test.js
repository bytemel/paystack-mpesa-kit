import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createMemoryStore } from "../lib/store.js";
import { createSandbox } from "../lib/sandbox.js";

const KEY = "sk_sandbox_test_only";

// The kit, with the sandbox playing Paystack, wired the way api/kit.js wires it on Vercel.
async function setup() {
  const paid = [];
  let base;
  const sandbox = createSandbox({ secretKey: KEY, siteUrl: "http://placeholder", send: (url, init) => fetch(url.replace("http://placeholder", base), init) });
  const store = createMemoryStore();
  const server = createApp({ secretKey: KEY, siteUrl: "http://placeholder", fetch: sandbox.fetch, store, onPaid: async (o) => { paid.push(o.reference); }, log: () => {} });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const pay = async () => (await fetch(`${base}/pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ item: "workshop-ticket", quantity: 2, email: "wanjiru@example.com" }) })).json();
  const status = async (ref) => (await (await fetch(`${base}/verify/${ref}`)).json()).status;
  return { sandbox, store, server, paid, pay, status, close: () => new Promise((r) => server.close(r)) };
}

test("approve: the signed webhook settles the order once, and replays are duplicates", async () => {
  const t = await setup();
  try {
    const order = await t.pay();
    assert.equal(order.ok, true);
    assert.match(order.authorization_url, /\/sandbox\/pay\?reference=ORD-/);
    assert.equal(await t.status(order.reference), "pending");
    const done = await t.sandbox.complete(order.reference, { outcome: "success", channel: "mobile_money" });
    assert.equal(done.webhook.status, 200);
    assert.equal(JSON.parse(done.webhook.body).status, "paid");
    assert.equal(await t.status(order.reference), "paid");
    const again = await t.sandbox.replay(order.reference);
    assert.equal(JSON.parse(again.webhook.body).duplicate, true);
    assert.deepEqual(t.paid, [order.reference], "onPaid ran exactly once");
    assert.equal((await t.sandbox.complete(order.reference)).ok, false, "a finished payment cannot be finished again");
  } finally { await t.close(); }
});

test("a forged signature is refused", async () => {
  const t = await setup();
  try {
    const order = await t.pay();
    await t.sandbox.complete(order.reference, { outcome: "success" });
    const forged = await t.sandbox.replay(order.reference, { forge: true });
    assert.equal(forged.webhook.status, 401);
  } finally { await t.close(); }
});

test("half the amount goes to review, never paid", async () => {
  const t = await setup();
  try {
    const order = await t.pay();
    const done = await t.sandbox.complete(order.reference, { outcome: "underpaid" });
    assert.equal(JSON.parse(done.webhook.body).status, "review");
    assert.equal(await t.status(order.reference), "review");
    assert.deepEqual(t.paid, []);
  } finally { await t.close(); }
});

test("decline sends no webhook; the return page learns it through verify", async () => {
  const t = await setup();
  try {
    const order = await t.pay();
    const done = await t.sandbox.complete(order.reference, { outcome: "failed", channel: "card" });
    assert.equal(done.webhook, null);
    assert.equal(await t.status(order.reference), "failed");
  } finally { await t.close(); }
});

test("the sandbox API wants the right key, like Paystack", async () => {
  const sandbox = createSandbox({ secretKey: KEY, siteUrl: "https://shop.example" });
  const res = await sandbox.fetch("https://api.paystack.co/transaction/verify/x", { method: "GET", headers: { authorization: "Bearer wrong" } });
  assert.equal(res.status, 401);
  const missing = await sandbox.fetch("https://api.paystack.co/transaction/verify/nope", { method: "GET", headers: { authorization: `Bearer ${KEY}` } });
  assert.equal((await missing.json()).status, false);
});

test("direct M-Pesa prompt: the sandbox phone approves, the webhook settles the order once", async () => {
  const t = await setup();
  try {
    const res = await fetch(`http://127.0.0.1:${t.server.address().port}/pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ item: "workshop-ticket", quantity: 1, email: "wanjiru@example.com", phone: "0712 345 678" }) });
    const order = await res.json();
    assert.equal(order.ok, true);
    assert.equal(order.mpesa, true);
    assert.equal(await t.status(order.reference), "pending");
    const done = await t.sandbox.complete(order.reference, { outcome: "success", channel: "mobile_money" });
    assert.equal(JSON.parse(done.webhook.body).status, "paid");
    assert.equal(await t.status(order.reference), "paid");
    assert.deepEqual(t.paid, [order.reference]);
    const declined = await (await fetch(`http://127.0.0.1:${t.server.address().port}/pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ item: "workshop-ticket", email: "w@example.com", phone: "0712345678" }) })).json();
    await t.sandbox.complete(declined.reference, { outcome: "failed" });
    assert.equal(await t.status(declined.reference), "failed");
  } finally { await t.close(); }
});

test("the sandbox charge refuses a phone that is not a Kenyan M-Pesa number", async () => {
  const sandbox = createSandbox({ secretKey: KEY, siteUrl: "https://shop.example" });
  const res = await sandbox.fetch("https://api.paystack.co/charge", { method: "POST", headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify({ reference: "R1", email: "a@b.co", amount: 100, currency: "KES", mobile_money: { phone: "0712345678", provider: "mpesa" } }) });
  assert.equal(res.status, 400);
});
