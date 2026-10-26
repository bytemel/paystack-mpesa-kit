// Paystack checkout for Kenya (M-Pesa and card) on plain node:http. No dependencies.
// Run: node --env-file=.env server.js   (needs PAYSTACK_SECRET_KEY; see .env.example)
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { toSubunit, formatKES } from "./lib/money.js";
import { isValidSignature } from "./lib/signature.js";
import { createMemoryStore } from "./lib/store.js";
import { createPaystack } from "./lib/paystack.js";

// Prices live on the server. The browser sends an item id and a quantity, never an amount.
export const CATALOG = {
  "mentorship-hour": { name: "One hour mentorship session", priceKes: 1500 },
  "workshop-ticket": { name: "Saturday workshop ticket", priceKes: 2500 },
};

const REFERENCE_RE = /^ORD-[a-z0-9]{6,12}-[a-f0-9]{16}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[a-z]{2,}$/i;
const MAX_QUANTITY = 10;
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/checkout.js": ["checkout.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/demo.js": ["demo.js", "text/javascript; charset=utf-8"],
};
const PUBLIC_DIR = fileURLToPath(new URL("./public/", import.meta.url));

// A long random part means nobody can guess someone else's reference and read their order status.
export const newReference = () => `ORD-${Date.now().toString(36)}-${randomBytes(8).toString("hex")}`;

function send(res, status, body, headers = {}) {
  const json = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(json);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error("Body too large"), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function createApp({
  secretKey = process.env.PAYSTACK_SECRET_KEY,
  siteUrl = process.env.SITE_URL || "http://localhost:3000",
  fetch = globalThis.fetch,
  store = createMemoryStore(),
  catalog = CATALOG,
  onPaid = async () => {}, // send the receipt, release the ticket, tell the team. Runs once per order.
  log = (...a) => console.log(...a),
} = {}) {
  const paystack = secretKey ? createPaystack({ secretKey, fetch }) : null;
  const notConfigured = { ok: false, message: "Payments are not set up yet. Add PAYSTACK_SECRET_KEY and restart." };

  // The one place an order becomes paid. The webhook, the return page and any retry all land here.
  async function settle(order, tx) {
    if (order.status !== "pending") return order.status;
    if (tx.status === "success") {
      const matches = tx.reference === order.reference && tx.currency === order.currency && Number(tx.amount) === order.amount;
      if (!matches) {
        const { changed } = await store.transition(order.reference, "review", { note: `Paystack says ${tx.currency} ${tx.amount}, order expects ${order.currency} ${order.amount}` });
        if (changed) log(`ALERT ${order.reference}: paid amount or currency does not match the order. Check it in the Paystack dashboard.`);
        return "review";
      }
      const { changed, order: paid } = await store.transition(order.reference, "paid", { channel: tx.channel || null, paystackId: tx.id ?? null, paidAt: tx.paid_at || new Date().toISOString() });
      if (changed) {
        log(`paid ${order.reference} ${formatKES(order.amount)} via ${tx.channel || "unknown channel"}`);
        await onPaid(paid);
      }
      return "paid";
    }
    if (tx.status === "failed" || tx.status === "reversed") {
      await store.transition(order.reference, "failed", { note: `Paystack status ${tx.status}` });
      return "failed";
    }
    return "pending"; // abandoned, ongoing, pending: the payer may still finish
  }

  async function pay(req, res) {
    if (!paystack) return send(res, 503, notConfigured);
    let input;
    try { input = JSON.parse((await readBody(req, 16 * 1024)).toString("utf8") || "{}"); } catch (e) {
      return send(res, e.code === 413 ? 413 : 400, { ok: false, message: "Send a small JSON body." });
    }
    if (!input || typeof input !== "object") return send(res, 400, { ok: false, message: "Send a small JSON body." });
    const item = Object.hasOwn(catalog, input.item) ? catalog[input.item] : null;
    const quantity = Number(input.quantity ?? 1);
    const email = String(input.email || "").trim().toLowerCase();
    if (!item) return send(res, 400, { ok: false, message: "Pick something to pay for." });
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) return send(res, 400, { ok: false, message: `Quantity must be 1 to ${MAX_QUANTITY}.` });
    if (!EMAIL_RE.test(email)) return send(res, 400, { ok: false, message: "Enter a valid email address. Paystack sends the receipt there." });

    const amount = toSubunit(item.priceKes * quantity); // any "amount" field from the browser is ignored
    const reference = newReference();
    await store.create({ reference, email, item: input.item, quantity, amount, currency: "KES" });
    try {
      const data = await paystack.initialize({
        email,
        amount,
        currency: "KES",
        reference,
        callback_url: `${siteUrl.replace(/\/$/, "")}/`,
        channels: ["mobile_money", "card"],
        metadata: { item: input.item, quantity },
      });
      return send(res, 200, { ok: true, reference, authorization_url: data.authorization_url, amount: formatKES(amount) });
    } catch (e) {
      await store.transition(reference, "failed", { note: `initialize failed: ${e.message}` });
      log(`initialize failed for ${reference}: ${e.message}`);
      return send(res, 502, { ok: false, message: "Could not start the payment. Please try again in a minute." });
    }
  }

  async function verify(res, reference) {
    if (!REFERENCE_RE.test(reference)) return send(res, 400, { ok: false, status: "unknown" });
    const order = await store.get(reference);
    if (!order) return send(res, 404, { ok: false, status: "unknown" });
    if (order.status !== "pending" || !paystack) return send(res, 200, { ok: true, status: order.status });
    try {
      return send(res, 200, { ok: true, status: await settle(order, await paystack.verify(reference)) });
    } catch (e) {
      log(`verify failed for ${reference}: ${e.message}`);
      return send(res, 200, { ok: true, status: "pending" });
    }
  }

  async function webhook(req, res) {
    if (!secretKey) return send(res, 503, notConfigured);
    let raw;
    try { raw = await readBody(req, 1024 * 1024); } catch { return send(res, 413, "Too large"); }
    if (!isValidSignature(raw, req.headers["x-paystack-signature"], secretKey)) return send(res, 401, "Bad signature");
    let event;
    try { event = JSON.parse(raw.toString("utf8")); } catch { return send(res, 400, "Bad JSON"); }
    if (event?.event !== "charge.success") return send(res, 200, { received: true, ignored: event?.event || "unknown" });
    const reference = String(event.data?.reference || "");
    const order = REFERENCE_RE.test(reference) ? await store.get(reference) : null;
    if (!order) {
      log(`webhook for unknown reference ${reference.slice(0, 64)}, ignored`);
      return send(res, 200, { received: true, ignored: "unknown reference" });
    }
    if (order.status !== "pending") return send(res, 200, { received: true, status: order.status, duplicate: true });
    try {
      // The signature proves Paystack sent it. Verifying again by API means we act on Paystack's
      // current record of the payment, not on the copy inside the event.
      const status = await settle(order, await paystack.verify(reference));
      return send(res, 200, { received: true, status });
    } catch (e) {
      log(`webhook verify failed for ${reference}: ${e.message}`);
      return send(res, 500, "Try again"); // a non 200 answer makes Paystack retry later
    }
  }

  async function serveStatic(res, path) {
    const [file, type] = STATIC[path];
    const body = await readFile(PUBLIC_DIR + file);
    res.writeHead(200, {
      "content-type": type,
      "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    res.end(body);
  }

  async function handle(req, res) {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
    try {
      const { pathname } = new URL(req.url, "http://localhost");
      if (req.method === "POST" && pathname === "/pay") return await pay(req, res);
      if (req.method === "POST" && pathname === "/webhooks/paystack") return await webhook(req, res);
      if (req.method === "GET" && pathname.startsWith("/verify/")) return await verify(res, decodeURIComponent(pathname.slice(8)));
      if (req.method === "GET" && pathname === "/catalog") {
        return send(res, 200, Object.entries(catalog).map(([id, i]) => ({ id, name: i.name, price: formatKES(toSubunit(i.priceKes)) })));
      }
      if (req.method === "GET" && Object.hasOwn(STATIC, pathname)) return await serveStatic(res, pathname);
      return send(res, 404, "Not found");
    } catch (e) {
      log(`error on ${req.method} ${req.url}: ${e.message}`);
      if (!res.headersSent) send(res, 500, { ok: false, message: "Something went wrong." });
    }
  }

  // A plain node:http server. handle is also exposed for hosts that bring their own server (Vercel, Express).
  const server = createServer(handle);
  server.handle = handle;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = process.env.PAYSTACK_SECRET_KEY || "";
  const port = Number(process.env.PORT) || 3000;
  // Say which mode we are in without ever printing the key.
  const mode = !key ? "NOT CONFIGURED (set PAYSTACK_SECRET_KEY)" : key.startsWith("sk_live_") ? "LIVE: real money" : key.startsWith("sk_test_") ? "test" : "unknown key type";
  createApp().listen(port, () => console.log(`Checkout on http://localhost:${port}  Paystack mode: ${mode}`));
}
