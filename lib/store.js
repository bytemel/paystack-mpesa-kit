// The order store. Three methods, so swapping memory for Supabase or Postgres is one small file.
// See the README for the SQL table and the matching queries.
//
//   create(order)                    insert a new order with status "pending"
//   get(reference)                   the order or null
//   transition(reference, to, patch) move a PENDING order to "paid", "failed" or "review" and
//                                    return { changed, order }. changed is true only for the one call
//                                    that moved it, which is what makes webhooks and retries idempotent.

export const STATUSES = ["pending", "paid", "failed", "review"];

export function createMemoryStore() {
  const orders = new Map();
  return {
    async create(order) {
      if (orders.has(order.reference)) throw new Error("Duplicate reference");
      const row = { ...order, status: "pending", createdAt: new Date().toISOString() };
      orders.set(order.reference, row);
      return { ...row };
    },
    async get(reference) {
      const row = orders.get(reference);
      return row ? { ...row } : null;
    },
    async transition(reference, to, patch = {}) {
      if (!STATUSES.includes(to) || to === "pending") throw new Error(`Bad status ${to}`);
      const row = orders.get(reference);
      if (!row) return { changed: false, order: null };
      if (row.status !== "pending") return { changed: false, order: { ...row } };
      Object.assign(row, patch, { status: to, updatedAt: new Date().toISOString() });
      return { changed: true, order: { ...row } };
    },
  };
}
