// Only on the live demo: when the server says it runs the sandbox, explain it, play the payer's phone
// and show the order ledger. On a real deployment /sandbox/status is a 404 and this script does nothing.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(Boolean)); return n; };
const when = new Intl.DateTimeFormat("en-KE", { timeZone: "Africa/Nairobi", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function json(url, init) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  } catch (e) {
    return { status: 0, data: { ok: false, message: e.name === "TimeoutError" ? "No answer in 20 seconds. Try again." : "Could not reach the server. Try again." } };
  }
}
const post = (url, body) => json(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function ledger() {
  const { data } = await json("/sandbox/orders");
  if (!data.ok) return;
  $("ledger").replaceChildren(...(data.orders.length ? data.orders.map((o) => el("tr", {},
    el("td", { className: "when", textContent: when.format(new Date(o.at)) }),
    el("td", { textContent: `${o.amount}` }),
    el("td", { textContent: o.email }),
    el("td", {}, el("span", { className: `st st-${o.status}`, textContent: o.status })))) : [el("tr", {}, el("td", { colSpan: 4, textContent: "No orders yet. Make the first one." }))]));
}

let replayRef = null;
function enableReplay(ref) {
  replayRef = ref;
  $("replay").hidden = false;
  $("replay-out").textContent = "";
}
const show = (label, r) => { $("replay-out").textContent = `${label}: ${r.data.webhook ? `HTTP ${r.data.webhook.status} ${r.data.webhook.body}` : `${r.status ? `HTTP ${r.status} ` : ""}${r.data.message || ""}`}`; ledger(); };

(async () => {
  const { data } = await json("/sandbox/status");
  if (!data.sandbox) return;
  $("demo").hidden = false;
  ledger();
  $("again").addEventListener("click", async () => show("Same webhook again", await post("/sandbox/replay", { reference: replayRef })));
  $("forge").addEventListener("click", async () => show("Forged signature", await post("/sandbox/replay", { reference: replayRef, forge: true })));

  // The sandbox phone: answers the M-Pesa prompt the checkout just sent.
  let promptRef = null;
  document.addEventListener("mpesa:prompt", (e) => { promptRef = e.detail.reference; $("sbx-phone").hidden = false; ledger(); });
  document.addEventListener("mpesa:done", (e) => { $("sbx-phone").hidden = true; if (e.detail.status === "paid") enableReplay(e.detail.reference); ledger(); });
  const answer = async (outcome) => {
    for (const b of [$("sbx-approve"), $("sbx-decline")]) b.disabled = true;
    const r = await post("/sandbox/complete", { reference: promptRef, outcome, channel: "mobile_money" });
    for (const b of [$("sbx-approve"), $("sbx-decline")]) b.disabled = false;
    if (!r.data.ok) { $("wait-count").textContent = r.data.message || "The sandbox did not answer. Try again."; return; }
    $("sbx-phone").hidden = true;
  };
  $("sbx-approve").addEventListener("click", () => answer("success"));
  $("sbx-decline").addEventListener("click", () => answer("failed"));

  const ref = new URLSearchParams(location.search).get("reference");
  if (ref) enableReplay(ref);
  setTimeout(ledger, 4000);
})();
