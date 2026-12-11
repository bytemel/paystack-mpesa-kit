// A stand-in for the two Paystack endpoints the kit calls, for demos and tests with no Paystack
// account. Pass sandbox.fetch to createApp({ fetch }) and the kit runs its real code: initialize,
// the signed webhook, verify by API and the idempotent settle. No money moves anywhere.
//
// The "checkout page" is yours to draw (see public/sandbox.html). When the payer picks an outcome,
// call sandbox.complete(): it records the result and sends a webhook signed the way Paystack signs it.
import { signPayload } from "./signature.js";

export function createMemoryTxStore() {
  const rows = new Map();
  return {
    async insert(tx) { if (rows.has(tx.reference)) throw new Error("Duplicate reference"); rows.set(tx.reference, { ...tx }); },
    async get(reference) { const r = rows.get(reference); return r ? { ...r } : null; },
    // Moves an "ongoing" transaction to its outcome once. Returns the row, or null if it was not ongoing.
    async finish(reference, patch) {
      const r = rows.get(reference);
      if (!r || r.status !== "ongoing") return null;
      Object.assign(r, patch);
      return { ...r };
    },
  };
}

const reply = (status, json) => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });

export function createSandbox({ secretKey, siteUrl, txStore = createMemoryTxStore(), send = globalThis.fetch }) {
  if (!secretKey) throw new Error("The sandbox needs a secret to sign webhooks with");
  const base = siteUrl.replace(/\/$/, "");
  let nextId = Date.now() % 1e9;

  // Answers like api.paystack.co does for the two calls in lib/paystack.js.
  async function fetch(url, init = {}) {
    const auth = init.headers?.authorization || init.headers?.Authorization;
    if (auth !== `Bearer ${secretKey}`) return reply(401, { status: false, message: "Invalid key" });
    const path = new URL(url).pathname;
    if (init.method === "POST" && path === "/transaction/initialize") {
      const b = JSON.parse(init.body);
      await txStore.insert({
        reference: b.reference, email: b.email, amount: b.amount, currency: b.currency || "NGN",
        callbackUrl: b.callback_url || base, status: "ongoing", channel: null, paidAmount: null, id: ++nextId, paidAt: null,
      });
      return reply(200, { status: true, message: "Authorization URL created", data: { authorization_url: `${base}/sandbox/pay?reference=${encodeURIComponent(b.reference)}`, access_code: `sandbox_${nextId}`, reference: b.reference } });
    }
    // The direct M-Pesa prompt. A real phone would ring here; in the sandbox the demo page shows Approve and Decline.
    if (init.method === "POST" && path === "/charge") {
      const b = JSON.parse(init.body);
      if (b.mobile_money?.provider !== "mpesa" || !/^\+254[17]\d{8}$/.test(b.mobile_money?.phone || "")) return reply(400, { status: false, message: "Invalid mobile money details" });
      await txStore.insert({
        reference: b.reference, email: b.email, amount: b.amount, currency: b.currency || "NGN",
        callbackUrl: base, status: "ongoing", channel: null, paidAmount: null, id: ++nextId, paidAt: null,
      });
      return reply(200, { status: true, message: "Charge attempted", data: { reference: b.reference, status: "pay_offline", display_text: "Please complete authorization process on your mobile phone" } });
    }
    const m = path.match(/^\/transaction\/verify\/(.+)$/);
    if (init.method === "GET" && m) {
      const tx = await txStore.get(decodeURIComponent(m[1]));
      if (!tx) return reply(400, { status: false, message: "Transaction reference not found" });
      return reply(200, { status: true, message: "Verification successful", data: transaction(tx) });
    }
    return reply(404, { status: false, message: "Not available in the sandbox" });
  }

  function transaction(tx) {
    return {
      id: tx.id, reference: tx.reference, status: tx.status === "ongoing" ? "ongoing" : tx.status,
      amount: tx.paidAmount ?? tx.amount, currency: tx.currency, channel: tx.channel, paid_at: tx.paidAt,
      customer: { email: tx.email },
    };
  }

  // Signs and posts a charge.success event to the shop's webhook, exactly as Paystack would.
  async function deliver(tx, { forge = false } = {}) {
    const raw = JSON.stringify({ event: "charge.success", data: transaction(tx) });
    const signature = forge ? signPayload(raw, "not-the-real-secret") : signPayload(raw, secretKey);
    const res = await send(`${base}/webhooks/paystack`, { method: "POST", headers: { "content-type": "application/json", "x-paystack-signature": signature }, body: raw });
    return { status: res.status, body: await res.text() };
  }

  // outcome: "success", "failed", or "underpaid" (Paystack reports less than the order: the kit must not mark it paid).
  async function complete(reference, { outcome = "success", channel = "mobile_money" } = {}) {
    const tx = await txStore.get(reference);
    if (!tx) return { ok: false, message: "No such payment." };
    if (tx.status !== "ongoing") return { ok: false, message: "This payment is already finished.", callbackUrl: tx.callbackUrl };
    const paid = outcome === "success" || outcome === "underpaid";
    const done = await txStore.finish(reference, {
      status: paid ? "success" : "failed",
      channel: ["mobile_money", "card"].includes(channel) ? channel : "mobile_money",
      paidAmount: outcome === "underpaid" ? Math.max(100, Math.floor(tx.amount / 2)) : tx.amount,
      paidAt: paid ? new Date().toISOString() : null,
    });
    if (!done) return { ok: false, message: "This payment is already finished.", callbackUrl: tx.callbackUrl };
    // Paystack sends no charge.success for a failed charge; the return page finds out through verify.
    const webhook = paid ? await deliver(done) : null;
    return { ok: true, webhook, callbackUrl: done.callbackUrl };
  }

  async function replay(reference, { forge = false } = {}) {
    const tx = await txStore.get(reference);
    if (!tx || tx.status !== "success") return { ok: false, message: "Only a successful payment has a webhook to send again." };
    return { ok: true, webhook: await deliver(tx, { forge }) };
  }

  return { fetch, complete, replay, transaction: async (reference) => { const tx = await txStore.get(reference); return tx ? transaction(tx) : null; } };
}
