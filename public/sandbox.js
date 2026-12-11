// The sandbox checkout. It asks the server to play Paystack: record the outcome and send the signed webhook.
const $ = (id) => document.getElementById(id);
const reference = new URLSearchParams(location.search).get("reference") || "";
const TIMEOUT_MS = 20000;

async function call(url, init) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const data = await res.json().catch(() => ({ ok: false, message: "No answer." }));
    return { status: res.status, data };
  } catch (e) {
    return { status: 0, data: { ok: false, retry: true, message: e.name === "TimeoutError" ? "The shop did not answer in 20 seconds. Press Try again: a payment is never counted twice." : "Could not reach the shop. Check your connection and press Try again." } };
  }
}
function fail(message, retry) {
  $("error").textContent = message;
  $("error").hidden = false;
  $("go").disabled = !retry;
  $("go").textContent = retry ? "Try again" : "Pay";
}

(async () => {
  $("ref").textContent = reference;
  const { data } = await call(`/sandbox/tx?reference=${encodeURIComponent(reference)}`);
  if (!data.ok) return fail(data.message, data.retry);
  $("amount").textContent = data.tx.amount;
  $("email").textContent = data.tx.email;
  if (data.tx.status !== "ongoing") fail("This payment is already finished.", false);
})();

$("sbx").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $("error").hidden = true;
  $("go").disabled = true;
  $("go").textContent = f.get("channel") === "mobile_money" ? "Waiting for the M-Pesa prompt..." : "Charging the card...";
  await new Promise((r) => setTimeout(r, 900));
  const { data } = await call("/sandbox/complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reference, outcome: f.get("outcome"), channel: f.get("channel") }) });
  // A timeout may still have reached the shop. "Already finished" then means it went through: show the way back.
  if (!data.ok && !(data.redirect && /already finished/.test(data.message || ""))) return fail(data.message, data.retry);
  $("go").disabled = false;
  $("go").textContent = "Done";
  $("sbx").hidden = true;
  $("sent").hidden = false;
  if (data.webhook) {
    $("sent-text").textContent = `The sandbox sent a charge.success webhook, signed with HMAC SHA512 like Paystack does. The shop checked the signature, asked "Paystack" to verify, and answered HTTP ${data.webhook.status}:`;
    $("sent-body").textContent = data.webhook.body;
  } else if (!data.ok) {
    $("sent-text").textContent = "This payment was already finished. Go back to the shop to see the result.";
    $("sent-body").hidden = true;
  } else {
    $("sent-text").textContent = "Declined. Paystack sends no webhook for a failed charge, so the shop finds out when the return page calls /verify.";
    $("sent-body").hidden = true;
  }
  $("back").href = data.redirect || "/";
  $("back").focus();
});
