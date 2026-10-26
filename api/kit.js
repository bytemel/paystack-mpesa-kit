// Vercel entry for the live demo. With PAYSTACK_SECRET_KEY set it is the kit against real Paystack
// (use an sk_test_ key). Without it, the sandbox in lib/sandbox.js plays Paystack, so anyone can click
// through a payment, watch the signed webhook land and see the order settle exactly once.
import { createHash } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { createApp } from "../server.js";
import { createSandbox } from "../lib/sandbox.js";
import { createPostgresStore, ORDERS_SQL } from "../lib/store-postgres.js";
import { formatKES } from "../lib/money.js";

const S = "paystack_kit";
const realKey = process.env.PAYSTACK_SECRET_KEY || "";
// The sandbox signs its webhooks with this. It is not a Paystack key and unlocks nothing outside this demo.
const sandboxKey = process.env.SANDBOX_SECRET || `sk_sandbox_${createHash("sha256").update(`${process.env.DATABASE_URL || ""}sandbox`).digest("hex").slice(0, 32)}`;
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
let ready = null;
const apps = new Map();

function migrate() {
  ready ??= sql.transaction((q) => [
    ...ORDERS_SQL(S).map((text) => q.query(text)),
    q.query(`create table if not exists ${S}.sandbox_tx (
      reference text primary key, email text not null, amount bigint not null, currency text not null,
      callback_url text not null, status text not null, channel text, paid_amount bigint, id bigint not null,
      paid_at timestamptz, created_at timestamptz not null default now())`),
    q.query(`create table if not exists ${S}.hits (bucket text primary key, n int not null, expires_at timestamptz not null)`),
  ]).catch((e) => { ready = null; throw e; });
  return ready;
}

const txStore = {
  async insert(tx) {
    await sql.query(`insert into ${S}.sandbox_tx (reference, email, amount, currency, callback_url, status, id) values ($1, $2, $3, $4, $5, 'ongoing', $6)`,
      [tx.reference, tx.email, tx.amount, tx.currency, tx.callbackUrl, tx.id]);
  },
  async get(reference) {
    const [r] = await sql.query(`select * from ${S}.sandbox_tx where reference = $1`, [reference]);
    return r ? fromRow(r) : null;
  },
  async finish(reference, patch) {
    const [r] = await sql.query(`update ${S}.sandbox_tx set status = $2, channel = $3, paid_amount = $4, paid_at = $5 where reference = $1 and status = 'ongoing' returning *`,
      [reference, patch.status, patch.channel, patch.paidAmount, patch.paidAt]);
    return r ? fromRow(r) : null;
  },
};
const fromRow = (r) => ({
  reference: r.reference, email: r.email, amount: Number(r.amount), currency: r.currency, callbackUrl: r.callback_url, status: r.status,
  channel: r.channel, paidAmount: r.paid_amount == null ? null : Number(r.paid_amount), id: Number(r.id), paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : null,
});

function appFor(siteUrl) {
  if (!apps.has(siteUrl)) {
    const store = createPostgresStore(sql, S);
    const sandbox = realKey ? null : createSandbox({ secretKey: sandboxKey, siteUrl, txStore });
    const app = createApp({ secretKey: realKey || sandboxKey, siteUrl, store, fetch: sandbox ? sandbox.fetch : globalThis.fetch });
    apps.set(siteUrl, { app, sandbox });
  }
  return apps.get(siteUrl);
}

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(body));
};
const readJson = (req) => new Promise((resolve) => {
  let raw = "";
  req.on("data", (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
  req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); } });
  req.on("error", () => resolve({}));
});
const mask = (email) => email.replace(/^(.).*?(.)?@(.).*$/, (_, a, b, c) => `${a}***${b || ""}@${c}***`);

async function allow(req, action, max, minutes) {
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "local";
  const bucket = `${action}:${createHash("sha256").update(`paystack-kit:${ip}`).digest("hex").slice(0, 32)}`;
  const [r] = await sql.query(`insert into ${S}.hits (bucket, n, expires_at) values ($1, 1, now() + make_interval(mins => $2))
    on conflict (bucket) do update set n = case when hits.expires_at < now() then 1 else hits.n + 1 end,
      expires_at = case when hits.expires_at < now() then excluded.expires_at else hits.expires_at end returning n`, [bucket, minutes]);
  return r.n <= max;
}

export default async function handler(req, res) {
  // Rewrites pass the public path in __p (see vercel.json).
  const u = new URL(req.url, "http://localhost");
  const p = u.searchParams.get("__p");
  if (p) { u.searchParams.delete("__p"); req.url = p + (u.search || ""); }
  const path = new URL(req.url, "http://localhost").pathname;
  if (!sql) return send(res, 503, { ok: false, message: "The database is not connected yet." });
  try {
    await migrate();
    const siteUrl = process.env.SITE_URL || `https://${req.headers["x-forwarded-host"] || req.headers.host}`;
    const { app, sandbox } = appFor(siteUrl);

    if (path.startsWith("/sandbox/")) {
      if (!sandbox) return send(res, 404, { ok: false, message: "The sandbox is off: this deployment talks to real Paystack." });
      if (req.method === "GET" && path === "/sandbox/status") return send(res, 200, { ok: true, sandbox: true });
      if (req.method === "GET" && path === "/sandbox/tx") {
        const tx = await txStore.get(String(new URL(req.url, "http://x").searchParams.get("reference") || ""));
        if (!tx) return send(res, 404, { ok: false, message: "No such payment." });
        return send(res, 200, { ok: true, tx: { reference: tx.reference, email: mask(tx.email), amount: formatKES(tx.amount), status: tx.status } });
      }
      if (req.method === "GET" && path === "/sandbox/orders") {
        const rows = await sql.query(`select reference, email, item, quantity, amount, status, channel, created_at from ${S}.orders order by created_at desc limit 8`);
        return send(res, 200, { ok: true, orders: rows.map((r) => ({ reference: r.reference, email: mask(r.email), item: r.item, quantity: r.quantity, amount: formatKES(Number(r.amount)), status: r.status, channel: r.channel, at: new Date(r.created_at).toISOString() })) });
      }
      if (req.method === "POST" && (path === "/sandbox/complete" || path === "/sandbox/replay")) {
        const b = await readJson(req);
        const reference = String(b.reference || "");
        const out = path === "/sandbox/complete"
          ? await sandbox.complete(reference, { outcome: ["success", "failed", "underpaid"].includes(b.outcome) ? b.outcome : "success", channel: b.channel })
          : await sandbox.replay(reference, { forge: b.forge === true });
        if (out.callbackUrl) {
          const back = new URL(out.callbackUrl);
          back.searchParams.set("trxref", reference);
          back.searchParams.set("reference", reference);
          out.redirect = back.href;
          delete out.callbackUrl;
        }
        return send(res, out.ok ? 200 : 409, out);
      }
      return send(res, 404, { ok: false, message: "Not found" });
    }

    if (req.method === "POST" && path === "/pay") {
      if (!(await allow(req, "pay", 20, 60))) return send(res, 429, { ok: false, message: "Too many checkouts from here. Try again in an hour." });
      // Keep the free database small: demo orders older than 7 days go.
      await sql.query(`delete from ${S}.orders where created_at < now() - interval '7 days'`);
      await sql.query(`delete from ${S}.sandbox_tx where created_at < now() - interval '7 days'`);
    }
    return app.handle(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { ok: false, message: "Something went wrong." });
  }
}

