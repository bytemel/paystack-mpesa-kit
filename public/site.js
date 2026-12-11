// Header logo and footer year, shared by the tools.
// The logo always lands on this tool's home page at the very top; on the home page it scrolls back up.
const logo = document.querySelector("[data-home]");
if (logo) {
  logo.addEventListener("click", (e) => {
    const home = new URL(logo.href).pathname;
    if (location.pathname.replace(/index\.html$/, "") !== home) return;
    e.preventDefault();
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: smooth ? "smooth" : "auto" });
    if (location.hash) history.replaceState(null, "", home + location.search);
  });
}

// Footer year, computed so it never goes stale.
for (const el of document.querySelectorAll("[data-year]")) el.textContent = new Date().getFullYear();
