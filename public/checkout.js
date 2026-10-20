// Browser side of the checkout. It shows prices for display only: the server decides what is charged.
const $ = (id) => document.getElementById(id);
let items = [];

function showError(msg) {
  $("error").textContent = msg;
  $("error").hidden = !msg;
}

function updateTotal() {
  const item = items.find((i) => i.id === $("item").value);
  const qty = Math.max(1, Math.min(10, Number($("quantity").value) || 1));
  if (!item) { $("total").textContent = "..."; return; }
  const each = Number(item.price.replace(/[^\d.]/g, ""));
  $("total").textContent = `KES ${(each * qty).toLocaleString("en-KE", { minimumFractionDigits: 2 })}`;
}

async function loadCatalog() {
  const res = await fetch("/catalog");
  items = await res.json();
  $("item").replaceChildren(...items.map((i) => new Option(`${i.name} (${i.price})`, i.id)));
  updateTotal();
}

async function checkReturn() {
  const ref = new URLSearchParams(location.search).get("reference");
  if (!ref) return;
  const box = $("result");
  box.hidden = false;
  box.textContent = "Checking your payment...";
  // The webhook usually lands first. If not, /verify asks Paystack directly. Try for about 30 seconds.
  for (let i = 0; i < 10; i++) {
    let status = "unknown";
    try { status = (await (await fetch(`/verify/${encodeURIComponent(ref)}`)).json()).status; } catch { /* retry */ }
    if (status === "paid") { box.className = "result ok"; box.textContent = "Payment received. Thank you! Your receipt is on its way to your email."; return; }
    if (status === "failed") { box.className = "result bad"; box.textContent = "The payment did not go through. No money was taken. You can try again below."; return; }
    if (status === "review") { box.className = "result bad"; box.textContent = "We got a payment but it needs a quick check by our team. We will email you."; return; }
    if (status === "unknown") { box.className = "result bad"; box.textContent = "We could not find that payment."; return; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  box.textContent = "Still waiting for confirmation. If you approved the M-Pesa prompt, you will get an email shortly. You can close this page.";
}

$("item").addEventListener("change", updateTotal);
$("quantity").addEventListener("input", updateTotal);
$("pay").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  const email = $("email").value.trim();
  if (!$("email").checkValidity() || !email) return showError("Enter a valid email address.");
  $("go").disabled = true;
  $("go").textContent = "Opening Paystack...";
  try {
    const res = await fetch("/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item: $("item").value, quantity: Number($("quantity").value), email }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message);
    location.assign(data.authorization_url);
  } catch (err) {
    showError(err.message || "Could not start the payment. Please try again.");
    $("go").disabled = false;
    $("go").textContent = "Pay with M-Pesa or card";
  }
});

loadCatalog().catch(() => showError("Could not load prices. Refresh the page."));
checkReturn();
