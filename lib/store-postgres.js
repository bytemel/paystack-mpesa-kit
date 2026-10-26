// The order store on Postgres (Neon over HTTP here, any driver with tagged templates works).
// transition() is one UPDATE ... WHERE status = 'pending', so when the webhook, the return page and a
// retry race each other, the database lets exactly one of them move the order.
import { STATUSES } from "./store.js";

const row = (r) => r && ({
  reference: r.reference, email: r.email, item: r.item, quantity: r.quantity, amount: Number(r.amount), currency: r.currency,
  status: r.status, channel: r.channel, paystackId: r.paystack_id == null ? null : Number(r.paystack_id), paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : null,
  note: r.note, createdAt: new Date(r.created_at).toISOString(), updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
});

export function createPostgresStore(sql, schema = "paystack_kit") {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error("Bad schema name");
  const t = `${schema}.orders`;
  return {
    async create(order) {
      const [r] = await sql.query(
        `insert into ${t} (reference, email, item, quantity, amount, currency) values ($1, $2, $3, $4, $5, $6) returning *`,
        [order.reference, order.email, order.item, order.quantity, order.amount, order.currency],
      );
      return row(r);
    },
    async get(reference) {
      const [r] = await sql.query(`select * from ${t} where reference = $1`, [reference]);
      return row(r) || null;
    },
    async transition(reference, to, patch = {}) {
      if (!STATUSES.includes(to) || to === "pending") throw new Error(`Bad status ${to}`);
      const [moved] = await sql.query(
        `update ${t} set status = $2, channel = coalesce($3, channel), paystack_id = coalesce($4, paystack_id),
           paid_at = coalesce($5, paid_at), note = coalesce($6, note), updated_at = now()
         where reference = $1 and status = 'pending' returning *`,
        [reference, to, patch.channel ?? null, patch.paystackId ?? null, patch.paidAt ?? null, patch.note ?? null],
      );
      if (moved) return { changed: true, order: row(moved) };
      const [now] = await sql.query(`select * from ${t} where reference = $1`, [reference]);
      return { changed: false, order: row(now) || null };
    },
  };
}

export const ORDERS_SQL = (schema = "paystack_kit") => [
  `create schema if not exists ${schema}`,
  `create table if not exists ${schema}.orders (
     reference text primary key,
     email text not null,
     item text not null,
     quantity int not null,
     amount bigint not null,           -- in the lowest unit: KES 1,500 is 150000
     currency text not null,
     status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'review')),
     channel text,
     paystack_id bigint,
     paid_at timestamptz,
     note text,
     created_at timestamptz not null default now(),
     updated_at timestamptz)`,
];
