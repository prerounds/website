// Small page helpers kept in a file (not inline) so the site can forbid inline scripts.
// 1. Queue for Vercel Web Analytics until its script loads.
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
// 2. Keep the copyright year current: "2026" becomes "2026–2027" and so on.
(function () {
  var y = new Date().getFullYear(), e = document.getElementById("yr");
  if (e && y > 2026) e.textContent = "2026\u2013" + y;
})();
// 3. Small "?" help buttons: hover or focus to read, tap or click to keep open.
(function () {
  var open = null, pinned = false;
  function popOf(btn) { return document.getElementById(btn.getAttribute("aria-controls")); }
  function close() {
    if (!open) return;
    var p = popOf(open);
    if (p) p.hidden = true;
    open.setAttribute("aria-expanded", "false");
    open = null; pinned = false;
  }
  function show(btn) {
    if (open === btn) return;
    close();
    var p = popOf(btn);
    if (!p) return;
    p.style.setProperty("--dx", "0px");
    p.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    open = btn;
    // Keep the note on screen when the button sits near an edge.
    // Inside the study room the note must also stay inside the room's frame, which clips its edges.
    var r = p.getBoundingClientRect(), w = document.documentElement.clientWidth, dx = 0;
    var frame = btn.closest(".sh-room"), f = frame ? frame.getBoundingClientRect() : null;
    var min = Math.max(12, f ? f.left + 12 : 0), max = Math.min(w - 12, f ? f.right - 12 : w);
    if (r.left < min) dx = min - r.left; else if (r.right > max) dx = max - r.right;
    p.style.setProperty("--dx", dx + "px");
  }
  var tipOf = function (el) { return el && el.closest ? el.closest(".tip") : null; };
  document.addEventListener("pointerover", function (e) {
    if (e.pointerType !== "mouse") return;
    var t = tipOf(e.target);
    if (t) show(t.querySelector(".tip-btn"));
  });
  document.addEventListener("pointerout", function (e) {
    if (e.pointerType !== "mouse" || pinned || !open) return;
    var t = tipOf(e.target);
    if (t && !t.contains(e.relatedTarget)) close();
  });
  document.addEventListener("focusin", function (e) {
    if (e.target.classList && e.target.classList.contains("tip-btn")) show(e.target);
  });
  document.addEventListener("focusout", function (e) { if (!pinned && open && e.target === open) close(); });
  document.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest(".tip-btn") : null;
    if (btn) {
      e.preventDefault();
      if (open === btn && pinned) close(); else { show(btn); pinned = true; }
      return;
    }
    if (open && !tipOf(e.target)) close();
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") close(); });
})();
