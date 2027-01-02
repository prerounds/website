// Small page helpers kept in a file (not inline) so the site can forbid inline scripts.
// 1. Queue for Vercel Web Analytics until its script loads.
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
// 2. Keep the copyright year current: "2026" becomes "2026–2027" and so on.
(function () {
  var y = new Date().getFullYear(), e = document.getElementById("yr");
  if (e && y > 2026) e.textContent = "2026\u2013" + y;
})();
