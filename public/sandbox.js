// The sandbox checkout. It asks the server to play Paystack: record the outcome and send the signed webhook.
const $ = (id) => document.getElementById(id);
const reference = new URLSearchParams(location.search).get("reference") || "";

async function call(url, init) {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({ ok: false, message: "No answer." }));
  return { status: res.status, data };
}

(async () => {
  $("ref").textContent = reference;
  const { data } = await call(`/sandbox/tx?reference=${encodeURIComponent(reference)}`);
  if (!data.ok) { $("error").textContent = data.message; $("error").hidden = false; $("go").disabled = true; return; }
  $("amount").textContent = data.tx.amount;
  $("email").textContent = data.tx.email;
  if (data.tx.status !== "ongoing") { $("error").textContent = "This payment is already finished."; $("error").hidden = false; $("go").disabled = true; }
})();

$("sbx").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $("go").disabled = true;
  $("go").textContent = f.get("channel") === "mobile_money" ? "Waiting for the M-Pesa prompt..." : "Charging the card...";
  await new Promise((r) => setTimeout(r, 900));
  const { data } = await call("/sandbox/complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reference, outcome: f.get("outcome"), channel: f.get("channel") }) });
  if (!data.ok) { $("error").textContent = data.message; $("error").hidden = false; return; }
  $("sbx").hidden = true;
  $("sent").hidden = false;
  if (data.webhook) {
    $("sent-text").textContent = `The sandbox sent a charge.success webhook, signed with HMAC SHA512 like Paystack does. The shop checked the signature, asked "Paystack" to verify, and answered HTTP ${data.webhook.status}:`;
    $("sent-body").textContent = data.webhook.body;
  } else {
    $("sent-text").textContent = "Declined. Paystack sends no webhook for a failed charge, so the shop finds out when the return page calls /verify.";
    $("sent-body").hidden = true;
  }
  $("back").href = data.redirect || "/";
});
