// Only on the live demo: when the server says it runs the sandbox, explain it and show the order ledger.
// On a real deployment /sandbox/status is a 404 and this script does nothing.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(Boolean)); return n; };

async function json(url, init) {
  const res = await fetch(url, init);
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function ledger() {
  const { data } = await json("/sandbox/orders");
  if (!data.ok) return;
  $("ledger").replaceChildren(...(data.orders.length ? data.orders.map((o) => el("tr", {},
    el("td", { textContent: new Date(o.at).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" }) }),
    el("td", { textContent: `${o.amount}` }),
    el("td", { textContent: o.email }),
    el("td", {}, el("span", { className: `st st-${o.status}`, textContent: o.status })))) : [el("tr", {}, el("td", { colSpan: 4, textContent: "No orders yet. Make the first one." }))]));
}

(async () => {
  const { data } = await json("/sandbox/status").catch(() => ({ data: {} }));
  if (!data.sandbox) return;
  $("demo").hidden = false;
  ledger();
  const ref = new URLSearchParams(location.search).get("reference");
  if (!ref) return;
  $("replay").hidden = false;
  const show = (label, r) => { $("replay-out").textContent = `${label}: HTTP ${r.data.webhook ? r.data.webhook.status : r.status} ${r.data.webhook ? r.data.webhook.body : r.data.message || ""}`; ledger(); };
  $("again").addEventListener("click", async () => show("Same webhook again", await json("/sandbox/replay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reference: ref }) })));
  $("forge").addEventListener("click", async () => show("Forged signature", await json("/sandbox/replay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reference: ref, forge: true }) })));
  setTimeout(ledger, 4000);
})();
