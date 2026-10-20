// Paystack wants amounts in the lowest currency unit: for KES that is cents, so KES 1,500 is 150000.
// Parse from a string so 19.99 never becomes 1998.9999 cents through floating point.

const MAX_KES = 10_000_000; // sanity cap per transaction; raise it if you really sell bigger things

export function toSubunit(amount) {
  const text = typeof amount === "number" ? String(amount) : String(amount ?? "").trim();
  if (typeof amount === "number" && !Number.isFinite(amount)) throw new RangeError("Amount must be a finite number");
  const m = text.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) throw new RangeError(`Amount "${text}" is not a positive number with at most 2 decimals`);
  const cents = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
  if (cents <= 0) throw new RangeError("Amount must be more than zero");
  if (cents > MAX_KES * 100) throw new RangeError(`Amount is over the KES ${MAX_KES.toLocaleString("en-KE")} cap`);
  return cents;
}

export function fromSubunit(cents) {
  if (!Number.isInteger(cents)) throw new RangeError("Subunit amount must be a whole number");
  return cents / 100;
}

export function formatKES(cents) {
  return `KES ${fromSubunit(cents).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
