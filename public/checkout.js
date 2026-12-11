// Browser side of the checkout. It shows prices for display only: the server decides what is charged.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(Boolean)); return n; };
const WAIT_SECONDS = 90; // how long to wait for the payer to answer the M-Pesa prompt before offering a retry
let items = [];
let method = "mpesa";
let polling = 0; // bumps on every new attempt so an old poll stops quietly

function showError(msg) {
  $("error").textContent = msg;
  $("error").hidden = !msg;
}
function showResult(kind, text) {
  $("result").className = `result ${kind}`;
  $("result").textContent = text;
  $("result").hidden = !text;
}

const chosen = () => items.find((i) => i.id === document.querySelector('input[name="item"]:checked')?.value);
function totalText() {
  const item = chosen();
  if (!item) return "";
  const qty = Math.max(1, Math.min(10, Number($("quantity").value) || 1));
  const each = Number(item.price.replace(/[^\d.]/g, ""));
  return `KES ${(each * qty).toLocaleString("en-KE", { minimumFractionDigits: 2 })}`;
}
function updateTotal() {
  const total = totalText();
  $("total").textContent = total || "...";
  $("go").textContent = total ? `Pay ${total}${method === "card" ? " by card" : ""}` : "Pay";
}
function setMethod(m) {
  method = m;
  for (const b of $("method").querySelectorAll("[data-method]")) b.setAttribute("aria-pressed", String(b.dataset.method === m));
  $("phone-field").hidden = m !== "mpesa";
  $("card-hint").hidden = m !== "card";
  updateTotal();
}

async function loadCatalog() {
  const res = await fetch("/catalog");
  items = await res.json();
  $("items").replaceChildren(...items.map((i, n) => el("label", { className: "opt" },
    el("input", { type: "radio", name: "item", value: i.id, checked: n === 0, required: true }),
    el("span", { className: "name", textContent: i.name }), el("span", { className: "price", textContent: i.price }))));
  updateTotal();
}

// Asks the server where the payment stands. The webhook usually lands first; /verify asks Paystack if not.
async function status(ref) {
  try { return (await (await fetch(`/verify/${encodeURIComponent(ref)}`, { signal: AbortSignal.timeout(10000) })).json()).status; } catch { return "pending"; }
}
const MESSAGES = {
  paid: ["ok", "Payment received. Thank you! Your receipt is on its way to your email."],
  failed: ["bad", "The payment did not go through. No money was taken. You can try again."],
  review: ["bad", "We got a payment but it needs a quick check by our team. We will email you."],
  unknown: ["bad", "We could not find that payment."],
};

async function checkReturn() {
  const ref = new URLSearchParams(location.search).get("reference");
  if (!ref) return;
  showResult("", "Checking your payment...");
  for (let i = 0; i < 10; i++) {
    const s = await status(ref);
    if (MESSAGES[s]) { showResult(...MESSAGES[s]); return; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  showResult("", "Still waiting for confirmation. If you approved the M-Pesa prompt, you will get an email shortly. You can close this page.");
}

// The M-Pesa prompt is on the payer's phone: poll until it is paid or failed, or the wait runs out.
async function waitForPhone(ref, phone, amount) {
  const mine = ++polling;
  $("pay").hidden = true;
  $("wait").hidden = false;
  $("wait-actions").hidden = true;
  $("wait-text").textContent = `We sent an M-Pesa prompt to ${phone} for ${amount}. Enter your M-Pesa PIN on your phone to pay.`;
  document.dispatchEvent(new CustomEvent("mpesa:prompt", { detail: { reference: ref } }));
  const end = Date.now() + WAIT_SECONDS * 1000;
  while (Date.now() < end) {
    $("wait-count").textContent = `Waiting for your phone. ${Math.ceil((end - Date.now()) / 1000)} seconds left.`;
    const s = await status(ref);
    if (mine !== polling) return;
    if (MESSAGES[s]) {
      $("wait").hidden = true;
      showResult(...MESSAGES[s]);
      document.dispatchEvent(new CustomEvent("mpesa:done", { detail: { reference: ref, status: s } }));
      if (s === "paid") history.replaceState(null, "", `/?reference=${encodeURIComponent(ref)}`);
      $("pay").hidden = false;
      resetButton();
      return;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (mine !== polling) return;
  document.dispatchEvent(new CustomEvent("mpesa:done", { detail: { reference: ref, status: "timeout" } }));
  $("wait-count").textContent = "We did not hear back from M-Pesa. If no prompt came, check the number and send it again. If you already paid, you will get an email, so do not pay twice.";
  $("wait-actions").hidden = false;
}

function resetButton() { $("go").disabled = false; updateTotal(); }

async function submit() {
  showError("");
  showResult("", "");
  const email = $("email").value.trim();
  if (!chosen()) return showError("Pick something to pay for.");
  if (!$("email").checkValidity() || !email) return showError("Enter a valid email address.");
  const phone = $("phone").value.trim();
  if (method === "mpesa" && !phone) return showError("Enter the M-Pesa number that should get the prompt.");
  $("go").disabled = true;
  $("go").textContent = method === "mpesa" ? "Sending the M-Pesa prompt..." : "Opening Paystack...";
  try {
    const res = await fetch("/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item: chosen().id, quantity: Number($("quantity").value), email, ...(method === "mpesa" ? { phone } : {}) }),
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message);
    if (data.mpesa) return waitForPhone(data.reference, phone, data.amount);
    location.assign(data.authorization_url);
  } catch (err) {
    showError(err.name === "TimeoutError" ? "The payment did not start in 30 seconds. Check your connection and try again." : err.message || "Could not start the payment. Please try again.");
    resetButton();
  }
}

$("items").addEventListener("change", updateTotal);
$("quantity").addEventListener("input", updateTotal);
$("method").addEventListener("click", (e) => { const b = e.target.closest("[data-method]"); if (b) setMethod(b.dataset.method); });
$("pay").addEventListener("submit", (e) => { e.preventDefault(); submit(); });
$("again-prompt").addEventListener("click", () => { $("wait").hidden = true; $("pay").hidden = false; submit(); });
$("edit-pay").addEventListener("click", () => { polling++; $("wait").hidden = true; $("pay").hidden = false; resetButton(); $("phone").focus(); });

setMethod("mpesa");
loadCatalog().catch(() => showError("Could not load prices. Refresh the page."));
checkReturn();
