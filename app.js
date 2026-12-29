// PreRounds sign-up: saves the sign-up in Supabase (insert-only access; the list can't be read from here)
// and emails a sign-in link.
const SUPABASE_URL = "https://chhkoajmaxjweugakhzm.supabase.co";
const SUPABASE_KEY = "sb_publishable_Oj-bEfguqOrt-5N-9pILLw_jhTFdI2r"; // public, insert-only key

// If a sign-in link ever lands on this page instead of the study rooms, pass it along.
if (/[#&]access_token=/.test(location.hash)) location.replace(`/rooms${location.hash}`);

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Remember which ad or link brought the visitor (e.g. ?utm_source=instagram&utm_campaign=launch).
const params = new URLSearchParams(location.search);
const clean = (v) => (v || "").replace(/[^\w.-]/g, "").slice(0, 40);
const campaign = [clean(params.get("utm_source")), clean(params.get("utm_campaign")), clean(params.get("utm_content"))]
  .filter(Boolean).join("/");

// Preference picker: read the current choices and keep the "Your study room" card in sync.
const builder = document.getElementById("build");
function readPrefs() {
  if (!builder) return null;
  const pick = (name) => builder.querySelector(`input[name="${name}"]:checked`)?.value || null;
  const hours = [...builder.querySelectorAll('input[name="hours"]:checked')].map((i) => i.value);
  return { noise: pick("noise"), format: pick("format"), hours, match: pick("match") };
}
function renderPrefs() {
  const p = readPrefs();
  if (!p) return;
  const text = { noise: p.noise, format: p.format, hours: p.hours.length ? p.hours.join(", ") : "Any time", match: p.match };
  for (const [key, value] of Object.entries(text)) {
    const el = builder.querySelector(`[data-out="${key}"]`);
    if (el && el.textContent !== value) {
      el.textContent = value;
      el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
    }
  }
}
if (builder) builder.addEventListener("change", renderPrefs);

// Email the visitor a sign-in link, so joining leads straight into the study rooms.
async function sendSignInLink(email) {
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/otp?redirect_to=${encodeURIComponent(`${location.origin}/rooms`)}`, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email, create_user: true, data: {}, gotrue_meta_security: {} }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function setNote(form, text, kind) {
  const note = form.querySelector(".form-note");
  note.textContent = text;
  note.classList.remove("is-success", "is-error");
  if (kind) note.classList.add(kind);
}

document.querySelectorAll("form.waitlist").forEach((form) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = form.elements.email;
    const stage = form.elements.stage;
    const name = form.elements.first_name;
    const button = form.querySelector("button[type=submit]");

    // Bots fill the hidden field; quietly accept and do nothing.
    if (form.elements.website.value) { setNote(form, "You're in. Check your email for your sign-in link.", "is-success"); return; }

    email.removeAttribute("aria-invalid");
    stage.removeAttribute("aria-invalid");
    const emailValue = email.value.trim();
    if (!EMAIL_RE.test(emailValue)) {
      email.setAttribute("aria-invalid", "true");
      email.focus();
      setNote(form, "Enter a valid email address, like name@school.edu.", "is-error");
      return;
    }

    const where = form.dataset.source || "site";
    // Stage is optional; when skipped we store "other" and tag the source so it can be told apart.
    const tag = stage.value ? where : `${where}-nostage`;
    const body = { email: emailValue, stage: stage.value || "other", source: (campaign ? `${campaign}|${tag}` : tag).slice(0, 100) };
    if (name && name.value.trim()) body.first_name = name.value.trim().slice(0, 80);
    if (form.hasAttribute("data-prefs")) body.preferences = readPrefs();

    button.disabled = true;
    const label = button.textContent;
    button.textContent = "Joining…";
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/waitlist`, {
        method: "POST",
        headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify(body),
      });
      if (res.status === 201 || res.status === 409) {
        const sent = await sendSignInLink(emailValue);
        const lead = res.status === 409 ? "Welcome back." : form.hasAttribute("data-prefs") ? "Your preferences are saved." : "You're in.";
        form.reset();
        setNote(form, sent
          ? `${lead} Check ${emailValue} for your sign-in link.`
          : `${lead} Sign in any time at prerounds.org/rooms.`, "is-success");
      } else {
        setNote(form, "Couldn't sign you up. Try again in a moment, or email hello@prerounds.org.", "is-error");
      }
    } catch {
      setNote(form, "Couldn't reach the server. Check your connection and try again.", "is-error");
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });
});

// Scroll reveal: sections fade up as they come into view.
const reveals = document.querySelectorAll(".reveal");
if ("IntersectionObserver" in window) {
  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) { entry.target.classList.add("in"); io.unobserve(entry.target); }
    });
  }, { threshold: 0.15, rootMargin: "0px 0px -40px 0px" });
  reveals.forEach((el) => io.observe(el));
} else {
  reveals.forEach((el) => el.classList.add("in"));
}

// Hero preview: the shared block timer counts down.
const timer = document.querySelector("[data-tick]");
if (timer && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  let left = Number(timer.dataset.tick);
  setInterval(() => {
    left = left > 0 ? left - 1 : 50 * 60;
    const m = Math.floor(left / 60), s = String(left % 60).padStart(2, "0");
    timer.textContent = `${m}:${s} left`;
  }, 1000);
}
