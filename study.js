// PreRounds Founding Study Hall page: schedule, sign-in, and the way in. The room itself is on /rooms.
import { supabase, $, store, sendSignInLink } from "/member.js";
import { SESSIONS, openSession, nextSession, describeSession, formatTime } from "/study-schedule.js";

const views = { out: $('[data-view="signed-out"]'), in: $('[data-view="signed-in"]') };

// ---------- Schedule ----------
function renderSchedule() {
  $("[data-sessions]").innerHTML = SESSIONS.map((s) => `<li>${describeSession(s)}</li>`).join("");
  const status = $("[data-status]");
  const enter = $("[data-enter-status]");
  const open = openSession();
  if (open) {
    status.innerHTML = open.startsIn > 0
      ? `<strong>Doors are open.</strong> The session starts in ${open.startsIn} min.`
      : `<strong>Open now</strong> until ${formatTime(open.end)} ET.`;
    status.classList.add("is-open");
    enter.textContent = "The Study Hall is open now.";
  } else {
    const next = nextSession();
    const days = Math.floor(next.inMinutes / 1440);
    const hours = Math.floor((next.inMinutes % 1440) / 60);
    const mins = next.inMinutes % 60;
    const when = days ? `${days}d ${hours}h` : hours ? `${hours}h ${mins}m` : `${mins} min`;
    status.textContent = `Next session: ${next.label}, ${formatTime(next.start)} ET (in ${when}). Doors open 10 minutes early.`;
    status.classList.remove("is-open");
    enter.textContent = `The next session is ${next.label}, ${formatTime(next.start)} ET. Doors open 10 minutes early.`;
  }
}

// ---------- Privacy panel (phones show titles first) ----------
$("[data-pv-toggle]")?.addEventListener("click", (e) => {
  const panel = e.currentTarget.closest(".sh-privacy");
  const open = panel.classList.toggle("open");
  e.currentTarget.setAttribute("aria-expanded", String(open));
  e.currentTarget.textContent = open ? "Show less" : "See how each one works";
});

// ---------- Sign-in ----------
function showSignedIn(s) {
  views.out.hidden = !!s;
  views.in.hidden = !s;
  if (s) {
    $("[data-who]").textContent = s.user.email;
    loadReminder(s);
  }
}
supabase.auth.onAuthStateChange((_event, s) => showSignedIn(s));
supabase.auth.getSession().then(({ data }) => showSignedIn(data.session));

$("[data-signin]").addEventListener("submit", async (e) => {
  e.preventDefault();
  const note = $("[data-signin-note]");
  const button = e.target.querySelector("button");
  button.disabled = true;
  // Remember that this visitor came for the Study Hall, so the sign-in link lands them at its door.
  store.set("pr-intent", JSON.stringify({ go: "hall", code: null, t: Date.now() }));
  const out = await sendSignInLink(e.target.email.value.trim(), "/rooms");
  button.disabled = false;
  note.textContent = out.message;
  note.className = `form-note ${out.ok ? "is-success" : "is-error"}`;
});
$("[data-signout]").addEventListener("click", () => supabase.auth.signOut());

// ---------- Night-before reminder emails ----------
const remindBox = $("[data-remind]");
const remindNote = $("[data-remind-note]");
let remindLoadedFor = null;
async function loadReminder(s) {
  if (remindLoadedFor === s.user.id) return;
  remindLoadedFor = s.user.id;
  try {
    const res = await fetch("/api/reminders", { headers: { Authorization: `Bearer ${s.access_token}` } });
    if (res.status === 503) { $(".sh-remind").hidden = true; return; }
    const body = await res.json();
    remindBox.checked = !!body.on;
  } catch { /* leave unchecked */ }
}
remindBox.addEventListener("change", async () => {
  const on = remindBox.checked;
  remindBox.disabled = true;
  remindNote.className = "form-note";
  remindNote.textContent = "Saving…";
  try {
    const { data } = await supabase.auth.getSession();
    const res = await fetch("/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token}` },
      body: JSON.stringify({ on }),
    });
    if (!res.ok) throw new Error();
    remindNote.textContent = on ? "You're set. Watch for our email on Wednesday evening." : "Reminders are off.";
    remindNote.className = "form-note is-success";
  } catch {
    remindBox.checked = !on;
    remindNote.textContent = "Couldn't save that. Please try again.";
    remindNote.className = "form-note is-error";
  } finally {
    remindBox.disabled = false;
  }
});

renderSchedule();
setInterval(renderSchedule, 30000);
