// The member area: sign-in, the lobby (floors, study rooms), progress, profile, and host tools.
import { supabase, $, $$, esc, rpc, api, toast, sendSignInLink, store, STAGE_SHORT, KINDS, fmtMinutes, fmtDay, fmtTime, fmtWhen } from "/member.js";
import { FLOORS, FLOOR_HOURS, HALL_RULE, floorsOpen, openSession, nextSession, formatTime, rhythm } from "/study-schedule.js";
import { openRoom, inRoom, goalKey } from "/room.js";

const params = new URLSearchParams(location.search);
const CAMERA_OFF = params.get("cam") === "off"; // lets us test a room without turning a camera on
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "";

let me = null;        // the member's profile
let userId = null;    // id of the signed-in member we last loaded
let counts = {};
let progress = null;

// What the visitor came to do, kept through the sign-in email round trip.
const intent = (() => {
  const fromUrl = { go: params.get("go"), code: params.get("code") };
  if (fromUrl.go || fromUrl.code) { store.set("pr-intent", JSON.stringify({ ...fromUrl, t: Date.now() })); return fromUrl; }
  try {
    const saved = JSON.parse(store.get("pr-intent") || "null");
    if (saved && Date.now() - saved.t < 2 * 3600e3) return saved;
  } catch { /* ignore */ }
  return {};
})();
const clearIntent = () => { intent.go = intent.code = null; store.set("pr-intent", "null"); };

const views = Object.fromEntries($$("[data-view]").map((el) => [el.dataset.view, el]));
function show(name) {
  for (const [key, el] of Object.entries(views)) el.hidden = key !== name;
}
const note = (sel, text, kind) => {
  const el = $(sel);
  el.textContent = text || "";
  el.className = `form-note${kind ? ` is-${kind}` : ""}`;
};
function banner(text, warn) {
  const el = $("[data-banner]");
  el.hidden = !text;
  el.textContent = text || "";
  el.classList.toggle("is-warn", !!warn);
}

// ---------------------------------------------------------------- sign-in
supabase.auth.onAuthStateChange((_event, s) => onSession(s));
supabase.auth.getSession().then(({ data }) => onSession(data.session));

async function onSession(s) {
  const id = s?.user?.id || null;
  $("[data-account]").hidden = !s;
  if (s) $("[data-who]").textContent = s.user.email;
  if (!s) { userId = null; me = null; if (!inRoom()) show("signed-out"); return; }
  if (id === userId) return;
  userId = id;
  try {
    me = await rpc("my_profile");
    if (TZ && me.tz !== TZ) rpc("save_profile", { p: { tz: TZ } }).catch(() => {});
  } catch (err) {
    userId = null;
    views.loading.querySelector("p").innerHTML = `${esc(err.message)} The Thursday Study Hall is at <a href="/study">prerounds.org/study</a>.`;
    show("loading");
    return;
  }
  if (inRoom()) return;
  if (!me.name || !me.agreed) return showOnboard();
  showLobby();
}

$("[data-signin]").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = e.target.querySelector("button");
  button.disabled = true;
  const out = await sendSignInLink(e.target.email.value.trim(), "/rooms");
  button.disabled = false;
  note("[data-signin-note]", out.message, out.ok ? "success" : "error");
});
$("[data-signout]").addEventListener("click", () => supabase.auth.signOut());

// ---------------------------------------------------------------- first visit
function showOnboard() {
  const f = $("[data-onboard]");
  f.elements.name.value = me.name || "";
  f.stage.value = me.stage || "";
  f.agree.checked = !!me.agreed;
  show("onboard");
}
$("[data-onboard]").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.elements.name.value.trim();
  if (!name) return note("[data-onboard-note]", "Add the name others will see.", "error");
  if (!f.agree.checked) return note("[data-onboard-note]", "Please confirm you're 18 or older and agree to the community rules.", "error");
  const button = f.querySelector("button");
  button.disabled = true;
  try {
    me = await rpc("save_profile", { p: { name, stage: f.stage.value || null, agree: true, tz: TZ } });
    note("[data-onboard-note]", "");
    showLobby();
  } catch (err) { note("[data-onboard-note]", err.message, "error"); }
  finally { button.disabled = false; }
});

// ---------------------------------------------------------------- lobby
const floorName = (id) => FLOORS.find((f) => f.id === id)?.name || "Floor";
const floorRule = (f) => f.mic === "never" ? "Cameras on, microphones off. Silent, focused work in 50-minute blocks with 10-minute breaks."
  : f.mic === "checkin" ? "Cameras on. Microphones open for a short check-in at the start of each block and during breaks."
  : "Cameras on. Microphones open during the 10-minute breaks, quiet while the focus block runs.";

function showLobby() {
  show("lobby");
  renderHello();
  renderHall();
  renderFloors();
  fillProfile();
  buildDays();
  $("[data-tz]").textContent = TZ ? `Times are shown in your time zone (${TZ.replace(/_/g, " ")}).` : "";
  $('[data-tab="host"]').hidden = !me.host;
  $("[data-email]").textContent = me.email;
  if (me.suspended_until) banner(`Your account is paused until ${fmtWhen(me.suspended_until)}. Email hello@prerounds.org if you think this is a mistake.`, true);
  selectTab((location.hash || "").slice(1));
  refreshCounts();
  refreshRooms();
  refreshProgress();
  runIntent();
}

function renderHello() {
  const h = new Date().getHours();
  const part = h < 5 ? "Welcome back" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  $("[data-hello]").textContent = `${part}, ${me.name}${/[.!?]$/.test(me.name) ? "" : "."}`;
  const chips = [];
  if (me.founding) chips.push('<span class="is-founding">★ Founding member</span>');
  if (progress?.streak > 0) chips.push(`<span>${progress.streak}-day streak</span>`);
  if (progress?.week_minutes > 0) chips.push(`<span>${esc(fmtMinutes(progress.week_minutes))} this week</span>`);
  $("[data-chips]").innerHTML = chips.join("");
  $("[data-founding]").hidden = !me.founding;
}

function renderHall() {
  const open = openSession();
  const status = $("[data-hall-status]");
  const button = $("[data-hall-enter]");
  if (open) {
    status.textContent = open.startsIn > 0 ? `Doors are open. The session starts in ${open.startsIn} min.` : `Open now until ${formatTime(open.end)} ET.`;
    status.classList.add("is-open");
  } else {
    const next = nextSession();
    const d = Math.floor(next.inMinutes / 1440), hr = Math.floor((next.inMinutes % 1440) / 60), m = next.inMinutes % 60;
    status.textContent = `Next: ${next.label}, ${formatTime(next.start)} ET (in ${d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m} min`}).`;
    status.classList.remove("is-open");
  }
  button.disabled = !open && !me?.host;
  button.textContent = !open && me?.host ? "Open the hall (host)" : "Enter the Study Hall";
}

function renderFloors() {
  const open = floorsOpen() || me?.host;
  $("[data-floor-hours]").textContent = FLOOR_HOURS
    ? `Open every day, ${formatTime(FLOOR_HOURS.start)} to ${formatTime(FLOOR_HOURS.end === "24:00" ? "00:00" : FLOOR_HOURS.end)} ET. Sit down at a table of up to six.`
    : "Open every day, around the clock. Sit down at a table of up to six.";
  $("[data-floors]").innerHTML = FLOORS.map((f) => {
    const n = counts[f.id] || 0;
    const pref = me?.prefs?.noise === f.id ? '<span class="rm-pref">Your pick</span>' : "";
    return `<li>
      <span class="rm-level" aria-hidden="true">${f.level}</span>
      <span class="rm-floor-text"><strong>${esc(f.name)}${pref}</strong><span>${esc(f.blurb)}</span>
        <span class="rm-count${n ? " is-live" : ""}"><i></i>${n ? `${n} studying now` : "Be the first to sit down"}</span></span>
      <button type="button" class="btn btn-small" data-sit-floor="${f.id}"${open ? "" : " disabled"}>Sit down</button>
    </li>`;
  }).join("");
}
$("[data-floors]").addEventListener("click", (e) => {
  const id = e.target.closest("[data-sit-floor]")?.dataset.sitFloor;
  const f = FLOORS.find((x) => x.id === id);
  if (f) askToSit({ action: "sit", body: { floor: f.id }, title: `${f.name}: sit down`, rule: floorRule(f) });
});
$("[data-hall-enter]").addEventListener("click", () => askToSit({
  action: "hall", body: {}, title: "Founding Study Hall", rule: HALL_RULE + " The room runs in 50-minute focus blocks with 10-minute breaks.",
}));

async function refreshCounts() {
  try { counts = await rpc("floor_counts"); } catch { return; }
  if (!views.lobby.hidden) renderFloors();
}

// ---------------------------------------------------------------- sitting down
let sitting = null;
const sitDialog = $("[data-sit]");
// One line that says where the shared timer is right now, so nobody walks in confused.
function nowLine(anchor = 0) {
  const r = rhythm(Date.now(), anchor);
  const at = fmtTime(new Date(Date.now() + r.secondsLeft * 1000));
  return r.phase === "focus" ? `Right now: focus time. The next break is at ${at}.`
    : r.phase === "break" ? `Right now: a 10-minute break. Focus starts again at ${at}.`
    : `This room starts at ${at}.`;
}
function askToSit(request) {
  sitting = request;
  $("[data-sit-title]").textContent = request.title;
  $("[data-sit-rule]").textContent = request.rule;
  $("[data-sit-now]").textContent = nowLine(request.anchor || 0);
  let saved = {};
  try { saved = JSON.parse(store.get(goalKey()) || "{}"); } catch { /* ignore */ }
  $("#sit-goal").value = saved.text || "";
  note("[data-sit-note]", "");
  if (!sitDialog.open) sitDialog.showModal();
}
$("[data-sit-cancel]").addEventListener("click", () => { sitDialog.close(); sitting = null; });
$("[data-sit-form]").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!sitting) return;
  const go = $("[data-sit-go]");
  go.disabled = true;
  note("[data-sit-note]", "Getting your seat…");
  try {
    const join = await api(sitting.action, sitting.body);
    try {
      await openRoom(join, { goal: $("#sit-goal").value.trim(), cameraOff: CAMERA_OFF, onExit });
    } catch (err) {
      rpc("leave_room").catch(() => {});
      throw err;
    }
    sitDialog.close();
    sitting = null;
    banner("");
  } catch (err) {
    note("[data-sit-note]", err.message, "error");
  } finally {
    go.disabled = false;
  }
});

function onExit({ minutes, message }) {
  if (!me) return show("signed-out");
  show("lobby");
  banner([message, minutes >= 1 ? `You studied for ${fmtMinutes(minutes)}.` : ""].filter(Boolean).join(" "));
  refreshCounts();
  refreshRooms();
  refreshProgress();
}

// ---------------------------------------------------------------- study rooms
const peopleChips = (members) => members.map((m) => {
  const bits = [esc(m.me ? "You" : m.name || "Member")];
  if (m.founding) bits.push('<span class="star" title="Founding member">★</span>');
  if (STAGE_SHORT[m.stage]) bits.push(`· ${esc(STAGE_SHORT[m.stage])}`);
  if (m.reliability != null) bits.push(`· ${m.reliability}% reliable`);
  return `<span>${bits.join(" ")}</span>`;
}).join("");

const gcal = (r) => {
  const z = (iso) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const q = new URLSearchParams({
    action: "TEMPLATE", text: `PreRounds: ${r.label}`, dates: `${z(r.starts_at)}/${z(r.ends_at)}`,
    details: "Your PreRounds study room. Enter from https://prerounds.org/rooms up to 5 minutes before it starts.", location: "https://prerounds.org/rooms",
  });
  return `https://calendar.google.com/calendar/render?${q}`;
};

let myRooms = [];
async function refreshRooms() {
  let open = [];
  try { [myRooms, open] = await Promise.all([rpc("my_bookings"), rpc("open_rooms")]); } catch { return; }
  const now = Date.now();
  $("[data-my-rooms]").innerHTML = myRooms.map((r) => {
    const start = new Date(r.starts_at).getTime();
    const mins = Math.round((new Date(r.ends_at).getTime() - start) / 60000);
    const canEnter = now >= start - 5 * 60000;
    const meta = [KINDS[r.kind], floorName(r.floor), r.only_gender ? "Same gender only" : "", r.private ? `Private · code <span class="rm-code-tag">${esc(r.code)}</span>` : ""].filter(Boolean).join(" · ");
    return `<li>
      <div class="rm-row"><strong>${esc(r.label)}</strong><span class="rm-meta">${esc(fmtWhen(r.starts_at))} · ${esc(fmtMinutes(mins))}</span></div>
      <p class="rm-meta">${meta}</p>
      <div class="rm-people">${peopleChips(r.members)}</div>
      <div class="rm-actions">
        <button type="button" class="rm-mini" data-enter="${r.room_id}"${canEnter ? "" : " disabled"}>${canEnter ? "Enter room" : `Opens ${esc(fmtTime(new Date(start - 5 * 60000)))}`}</button>
        <a class="rm-mini is-quiet" href="${esc(gcal(r))}" target="_blank" rel="noopener">Add to calendar</a>
        ${r.private ? `<button type="button" class="rm-mini is-quiet" data-copy="${esc(r.code)}">Copy invite link</button>` : ""}
        ${now < start ? `<button type="button" class="rm-mini is-quiet" data-cancel="${r.room_id}">Cancel</button>` : ""}
      </div>
    </li>`;
  }).join("");
  $("[data-my-rooms-none]").hidden = myRooms.length > 0;

  $("[data-open-rooms]").innerHTML = open.map((r, i) => {
    const stages = [...new Set(r.stages.map((s) => STAGE_SHORT[s]).filter(Boolean))].join(", ");
    return `<li>
      <div class="rm-row"><strong>${esc(fmtWhen(r.starts_at))}</strong><span class="rm-meta">${esc(fmtMinutes(r.minutes))}</span></div>
      <p class="rm-meta">${esc([KINDS[r.kind], floorName(r.floor), r.same ? "Same gender only" : "", `${r.taken} of ${r.capacity} seats taken`, stages].filter(Boolean).join(" · "))}</p>
      <div class="rm-actions"><button type="button" class="rm-mini" data-join-open="${i}">Join this room</button></div>
    </li>`;
  }).join("");
  $("[data-open-rooms-none]").hidden = open.length > 0;
  $("[data-open-rooms]").onclick = async (e) => {
    const b = e.target.closest("[data-join-open]");
    if (!b) return;
    const r = open[Number(b.dataset.joinOpen)];
    b.disabled = true;
    try {
      await rpc("book_room", { p_start: r.starts_at, p_minutes: r.minutes, p_kind: r.kind, p_floor: r.floor, p_same: r.same });
      toast("You're in. The room is in your list.");
      refreshRooms();
    } catch (err) { b.disabled = false; toast(err.message); }
  };
}

$("[data-my-rooms]").addEventListener("click", async (e) => {
  const enter = e.target.closest("[data-enter]");
  const cancel = e.target.closest("[data-cancel]");
  const copy = e.target.closest("[data-copy]");
  if (enter) {
    const r = myRooms.find((x) => String(x.room_id) === enter.dataset.enter);
    const f = FLOORS.find((x) => x.id === r.floor) || FLOORS[0];
    askToSit({ action: "enter", body: { room_id: r.room_id }, title: r.label, rule: `${KINDS[r.kind]} on the ${f.name}. ${floorRule(f)}`, anchor: new Date(r.starts_at).getTime() });
  } else if (cancel) {
    cancel.disabled = true;
    try { await rpc("cancel_booking", { p_room: Number(cancel.dataset.cancel) }); toast("Booking cancelled."); }
    catch (err) { toast(err.message); }
    refreshRooms();
  } else if (copy) {
    const link = `${location.origin}/rooms?code=${copy.dataset.copy}`;
    try { await navigator.clipboard.writeText(link); toast("Invite link copied."); }
    catch { toast(`Share this code: ${copy.dataset.copy}`); }
  }
});

// Day and time pickers, in the member's own time zone.
function buildDays() {
  const day = $("#bk-day");
  const today = new Date();
  day.innerHTML = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    return `<option value="${i}">${esc(i < 2 ? fmtDay(d) : d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }))}</option>`;
  }).join("");
  buildTimes();
}
function buildTimes() {
  const offset = Number($("#bk-day").value || 0);
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const options = [];
  for (let m = 0; m < 1440; m += 30) {
    const t = new Date(base.getTime()); t.setHours(0, m, 0, 0);
    if (t.getTime() < now.getTime() - 5 * 60000) continue;
    options.push(`<option value="${t.toISOString()}">${esc(fmtTime(t))}</option>`);
  }
  const before = $("#bk-time").selectedOptions[0]?.textContent;
  $("#bk-time").innerHTML = options.join("");
  // Keep the time of day already chosen; otherwise start soon today, or at 9 AM on a later day.
  const all = [...$("#bk-time").options];
  const pick = all.find((o) => before && o.textContent === before)
    || (offset === 0 ? all.find((o) => new Date(o.value).getTime() > now.getTime() + 10 * 60000) : all.find((o) => new Date(o.value).getHours() === 9));
  if (pick) pick.selected = true;
}
$("#bk-day").addEventListener("change", buildTimes);
$("[data-book]").addEventListener("change", (e) => {
  if (e.target.name === "private") $("[data-title-wrap]").hidden = !e.target.checked;
});
$("[data-book]").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  if (!f.time.value) return note("[data-book-note]", "No start times are left today. Pick another day.", "error");
  if (f.same.checked && !me.gender) return note("[data-book-note]", "To use same-gender matching, add your gender in your profile first. It is never shown to anyone.", "error");
  const button = f.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const out = await rpc("book_room", {
      p_start: f.time.value, p_minutes: Number(f.minutes.value), p_kind: f.kind.value, p_floor: f.floor.value,
      p_same: f.same.checked, p_private: f.private.checked, p_title: f.elements.room_title.value.trim() || null,
    });
    const others = (out.members || 1) - 1;
    note("[data-book-note]", out.code
      ? `Your private room is ready. Share the code ${out.code} with the people you're inviting.`
      : out.matched ? `You're matched. ${others} other member${others === 1 ? "" : "s"} so far.`
      : "Booked. Members who book the same time, format, and floor will be seated with you.", "success");
    refreshRooms();
  } catch (err) { note("[data-book-note]", err.message, "error"); }
  finally { button.disabled = false; }
});
$("[data-code]").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = e.target.code.value.trim();
  if (!code) return note("[data-code-note]", "Enter the room code.", "error");
  try {
    const out = await rpc("join_by_code", { p_code: code });
    e.target.reset();
    note("[data-code-note]", `You're in: ${out.room.label}, ${fmtWhen(out.room.starts_at)}.`, "success");
    refreshRooms();
  } catch (err) { note("[data-code-note]", err.message, "error"); }
});

// ---------------------------------------------------------------- progress
async function refreshProgress() {
  try { progress = await rpc("my_progress"); } catch { return; }
  renderHello();
  const rel = progress.reliability;
  const stats = [
    [fmtMinutes(progress.week_minutes), "This week"],
    [fmtMinutes(progress.today_minutes), "Today"],
    [fmtMinutes(progress.total_minutes), "All time"],
    [`${progress.streak} day${progress.streak === 1 ? "" : "s"}`, "Current streak"],
    [`${progress.goals_done} of ${progress.goals_set}`, "Goals checked off"],
    [rel.score == null ? "New" : `${rel.score}%`, rel.score == null ? "Reliability (after 3 booked rooms)" : `Reliability (${rel.attended} of ${rel.attended + rel.missed} rooms)`],
  ];
  $("[data-stats]").innerHTML = stats.map(([b, s]) => `<li><b>${esc(b)}</b><span>${esc(s)}</span></li>`).join("");
  const max = Math.max(60, ...progress.weeks.map((w) => w.minutes));
  $("[data-chart]").innerHTML = progress.weeks.map((w, i) => {
    const d = new Date(`${w.start}T12:00:00`);
    const hours = w.minutes / 60;
    const label = w.minutes ? `${hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10}h` : "";
    return `<div class="rm-bar${i === progress.weeks.length - 1 ? " is-now" : ""}">
      <div class="rm-bar-track"><div class="rm-bar-fill" style="height:${Math.max(2, Math.round((w.minutes / max) * 100))}%"><em>${label}</em></div></div>
      <small>${esc(d.toLocaleDateString(undefined, { month: "short", day: "numeric" }))}</small></div>`;
  }).join("");
  $("[data-recent]").innerHTML = progress.recent.map((s) => `<li>
    <div class="rm-row"><strong>${esc(fmtWhen(s.at))}</strong><span class="rm-meta">${esc(fmtMinutes(s.minutes))}</span></div>
    <p class="rm-meta">${esc([floorName(s.floor), KINDS[s.kind] || ""].filter(Boolean).join(" · "))}${s.goal ? ` · ${s.done ? "✓ " : ""}${esc(s.goal)}` : ""}</p></li>`).join("");
  $("[data-recent-none]").hidden = progress.recent.length > 0;
}

// ---------------------------------------------------------------- profile
function fillProfile() {
  const f = $("[data-profile]");
  f.elements.name.value = me.name || "";
  f.stage.value = me.stage || "";
  f.gender.value = me.gender || "";
  for (const key of ["noise", "format", "match"]) {
    for (const input of f.querySelectorAll(`input[name="${key}"]`)) input.checked = (me.prefs?.[key] || (key === "match" ? "anyone" : "")) === input.value;
  }
  for (const input of f.querySelectorAll('input[name="hours"]')) input.checked = (me.prefs?.hours || []).includes(input.value);
  $("[data-same-wrap]").hidden = false;
  $('[data-book] input[name="same"]').checked = me.prefs?.match === "same" && !!me.gender;
  if (me.prefs?.noise) { const r = $(`[data-book] input[name="floor"][value="${me.prefs.noise}"]`); if (r) r.checked = true; }
  if (me.prefs?.format && me.prefs.format !== "table") { const r = $(`[data-book] input[name="kind"][value="${me.prefs.format}"]`); if (r) r.checked = true; }
  refreshBlocks();
}
$("[data-profile]").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const pick = (name) => f.querySelector(`input[name="${name}"]:checked`)?.value || null;
  const name = f.elements.name.value.trim();
  if (!name) return note("[data-profile-note]", "Add the name others will see.", "error");
  if (pick("match") === "same" && !f.gender.value) return note("[data-profile-note]", "To use same-gender matching, choose your gender. It is never shown to anyone.", "error");
  const button = f.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    me = await rpc("save_profile", { p: {
      name, stage: f.stage.value || null, gender: f.gender.value || null,
      prefs: { noise: pick("noise"), format: pick("format"), match: pick("match"), hours: [...f.querySelectorAll('input[name="hours"]:checked')].map((i) => i.value) },
    } });
    note("[data-profile-note]", "Saved.", "success");
    renderHello();
    renderFloors();
    fillProfile();
  } catch (err) { note("[data-profile-note]", err.message, "error"); }
  finally { button.disabled = false; }
});

async function refreshBlocks() {
  let blocks = [];
  try { blocks = await rpc("my_blocks"); } catch { return; }
  $("[data-blocks]").innerHTML = blocks.map((b) => `<li><div class="rm-row"><strong>${esc(b.name)}</strong><button type="button" class="rm-mini is-quiet" data-unblock="${esc(b.id)}">Unblock</button></div></li>`).join("");
  $("[data-blocks-none]").hidden = blocks.length > 0;
}
$("[data-blocks]").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-unblock]");
  if (!b) return;
  b.disabled = true;
  try { await rpc("unblock_member", { p_user: b.dataset.unblock }); } catch (err) { toast(err.message); }
  refreshBlocks();
});

// ---------------------------------------------------------------- host
async function refreshHost() {
  if (!me?.host) return;
  let o;
  try { o = await rpc("host_overview"); } catch { return; }
  $("[data-host-stats]").innerHTML = [[o.members, "Members"], [o.active_week, "Studied in the last 7 days"], [o.reports.length, "Reports, last 30 days"], [o.paused.length, "Paused now"]]
    .map(([b, s]) => `<li><b>${esc(b)}</b><span>${esc(s)}</span></li>`).join("");
  $("[data-host-reports]").innerHTML = o.reports.map((r) => `<li>
    <div class="rm-row"><strong>${esc(r.reported)}</strong><span class="rm-meta">${esc(fmtWhen(r.at))}</span></div>
    <p class="rm-meta">${esc(r.reason)} · reported by ${esc(r.reporter || "a member")} · ${esc(r.room || "")}</p>
    ${r.reported_id ? `<div class="rm-actions"><button type="button" class="rm-mini is-quiet" data-pause="${esc(r.reported_id)}" data-days="7">Pause for 7 days</button></div>` : ""}</li>`).join("");
  $("[data-host-reports-none]").hidden = o.reports.length > 0;
  $("[data-host-paused]").innerHTML = o.paused.map((p) => `<li><div class="rm-row"><strong>${esc(p.name)}</strong><span class="rm-meta">until ${esc(fmtWhen(p.until))}</span></div>
    <div class="rm-actions"><button type="button" class="rm-mini is-quiet" data-pause="${esc(p.id)}" data-days="0">Lift the pause</button></div></li>`).join("");
  $("[data-host-paused-none]").hidden = o.paused.length > 0;
}
$('[data-panel="host"]').addEventListener("click", async (e) => {
  const b = e.target.closest("[data-pause]");
  if (!b) return;
  b.disabled = true;
  try { await api("pause", { user: b.dataset.pause, days: Number(b.dataset.days) }); toast(Number(b.dataset.days) ? "Account paused." : "Pause lifted."); }
  catch (err) { toast(err.message); }
  refreshHost();
});

// ---------------------------------------------------------------- tabs, deep links, upkeep
function selectTab(name) {
  const tab = ["study", "progress", "profile", "host"].includes(name) && (name !== "host" || me?.host) ? name : "study";
  for (const b of $$("[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  for (const p of $$("[data-panel]")) p.hidden = p.dataset.panel !== tab;
  if (tab === "host") refreshHost();
  if (tab === "progress") refreshProgress();
}
$(".rm-tabs").addEventListener("click", (e) => {
  const tab = e.target.closest("[data-tab]")?.dataset.tab;
  if (!tab) return;
  history.replaceState(null, "", tab === "study" ? location.pathname + location.search : `#${tab}`);
  selectTab(tab);
});

async function runIntent() {
  const { go, code } = intent;
  clearIntent();
  if (params.has("go") || params.has("code")) history.replaceState(null, "", CAMERA_OFF ? "/rooms?cam=off" : "/rooms");
  if (code) {
    $("#rm-code").value = code;
    $("[data-code]").requestSubmit();
  } else if (go === "hall") {
    if (openSession() || me.host) $("[data-hall-enter]").click();
    else banner("The Study Hall is closed right now. You can sit down on a floor any time.");
  } else if (FLOORS.some((f) => f.id === go)) {
    $(`[data-sit-floor="${go}"]`)?.click();
  }
}

setInterval(() => {
  if (!me || inRoom() || document.hidden || views.lobby.hidden) return;
  renderHall();
  refreshCounts();
}, 30000);
setInterval(() => { if (me && !inRoom() && !document.hidden && !views.lobby.hidden) refreshRooms(); }, 60000);
