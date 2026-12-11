// The two Paystack calls this kit needs. fetch is injected so tests never touch the network.
export class PaystackError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) {
    super(message);
    this.name = "PaystackError";
    this.status = status;
    this.retryable = retryable;
  }
}

export function createPaystack({ secretKey, fetch = globalThis.fetch, baseUrl = "https://api.paystack.co", timeoutMs = 15000 }) {
  if (!secretKey) throw new Error("PAYSTACK_SECRET_KEY is not set");

  async function call(method, path, body) {
    let res;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new PaystackError(`Could not reach Paystack (${e.name})`, { retryable: true });
    }
    let json = null;
    try { json = await res.json(); } catch { /* handled below */ }
    if (!res.ok || !json || json.status !== true) {
      // Paystack's own message is safe to log; it never contains the key.
      throw new PaystackError(json?.message || `Paystack answered HTTP ${res.status}`, { status: res.status, retryable: res.status >= 500 || res.status === 429 });
    }
    return json.data;
  }

  return {
    // POST /transaction/initialize: returns { authorization_url, access_code, reference }.
    initialize: (params) => call("POST", "/transaction/initialize", params),
    // POST /charge with mobile_money { phone: "+2547...", provider: "mpesa" }: sends the M-Pesa prompt (STK push)
    // to the payer's phone. Returns { reference, status, display_text }; the result arrives by webhook and verify.
    charge: (params) => call("POST", "/charge", params),
    // GET /transaction/verify/:reference: returns the transaction, including status, amount and currency.
    verify: (reference) => call("GET", `/transaction/verify/${encodeURIComponent(reference)}`),
  };
}
