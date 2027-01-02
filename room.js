// The study room itself: video tiles, the shared timer, goals, microphones, and safety buttons.
// Used for floor tables, the Thursday Study Hall, and booked rooms.
import { $, rpc, api, toast, fmtClock, fmtTime, store, STAGE_SHORT } from "/member.js";
import { FLOORS, HALL_RULE, rhythm } from "/study-schedule.js";

const STREAM_SDK = "https://esm.sh/@stream-io/video-client@1.61.2";
const VIDEO_TRACK = 2; // TrackType.VIDEO
const BEAT_MS = 45000;

const el = {
  room: $("#room"), name: $("[data-room-name]"), rule: $("[data-room-rule]"), block: $("[data-block]"), timer: $("[data-block-timer]"),
  goal: $("[data-goal]"), goalDone: $("[data-goal-done]"), goalBox: $("#room .sh-goal"), tiles: $("[data-tiles]"), empty: $("[data-empty]"),
  camera: $("[data-camera]"), mic: $("[data-mic]"), micNote: $("[data-mic-note]"), move: $("[data-move]"), leave: $("[data-leave]"),
  report: $("[data-report-panel]"), reportName: $("[data-report-name]"), reportReason: $("[data-report-reason]"), reportBlock: $("[data-report-block]"),
};

let S = null; // the room we're in, or null

export const inRoom = () => !!S;
export const goalKey = () => `sh-goal-${new Date().toLocaleDateString("en-CA")}`;
const savedGoal = () => { try { return JSON.parse(store.get(goalKey()) || "{}"); } catch { return {}; } };

// join: the answer from /api/room. options: { onExit({ minutes, message }), cameraOff }
export async function openRoom(join, options = {}) {
  const floor = FLOORS.find((f) => f.id === join.room.floor) || FLOORS[0];
  // "never": no sound at all. "checkin" and "breaks": open at set times. "open": muted to start, yours to unmute.
  const mic = join.room.kind === "hall" ? "open" : floor.mic;
  const { StreamVideoClient } = await import(STREAM_SDK);
  const client = new StreamVideoClient({ apiKey: join.apiKey, user: join.user, token: join.token });
  const call = client.call(join.call.type, join.call.id);
  S = {
    join, client, call, floor, mic, room: join.room, options,
    skew: (join.now || Date.now()) - Date.now(),
    anchor: join.room.starts_at && join.room.kind !== "hall" ? new Date(join.room.starts_at).getTime() : 0,
    endsAt: join.room.ends_at ? new Date(join.room.ends_at).getTime() : null,
    mates: new Map(), hidden: new Set(), canRemove: false, tiles: new Map(), unsub: [],
    lastPhase: null, micOpen: null, startedAt: Date.now(), leaving: false, moves: options.moves || [], endNoted: false,
  };
  const mine = S;
  try {
    await call.microphone.disable();
    if (options.cameraOff) await call.camera.disable();
    // A brand-new room can take a moment to appear at the video service, so try a few times.
    for (let attempt = 1; ; attempt++) {
      try { await call.join({ create: false }); break; }
      catch (err) {
        if (attempt >= 3 || /full|limit|participants|blocked/i.test(err?.message || "")) throw err;
        await new Promise((r) => setTimeout(r, 1200 * attempt));
      }
    }
  } catch (err) {
    S = null;
    try { await client.disconnectUser(); } catch { /* ignore */ }
    throw new Error(/full|limit|participants/i.test(err?.message || "") ? "That table just filled up. Please try again." : "Couldn't connect to the video room. Please try again.");
  }
  call.setViewport(el.tiles);

  el.name.textContent = join.room.kind === "hall" ? join.room.label : `${floor.name} · ${join.room.label}`;
  el.rule.textContent = (mic === "never" ? "Cameras on, microphones off."
    : mic === "open" ? HALL_RULE
    : mic === "checkin" ? "Microphones open for the first 2 minutes of each block and during breaks."
    : "Microphones open during breaks. Quiet while the focus block runs.")
    + " Every room keeps the same rhythm: 50 minutes of focus, then a 10-minute break.";
  el.mic.hidden = mic === "never";
  el.micNote.hidden = mic !== "never";
  el.move.hidden = join.room.kind !== "table";
  el.room.hidden = false;
  document.body.classList.add("in-room");
  window.scrollTo({ top: 0, behavior: "smooth" });

  if (!options.cameraOff) {
    try { await call.camera.enable(); } catch { toast("Camera blocked. Allow camera access in your browser to be seen."); }
  }

  mine.unsub.push(
    call.state.participants$.subscribe(renderTiles),
    call.camera.state.status$.subscribe((status) => {
      const on = status === "enabled";
      el.camera.textContent = on ? "Turn camera off" : "Turn camera on";
      el.camera.setAttribute("aria-pressed", String(on));
    }),
    call.microphone.state.status$.subscribe((status) => {
      const on = status === "enabled";
      el.mic.textContent = on ? "Mute" : "Unmute";
      el.mic.setAttribute("aria-pressed", String(on));
    }),
    call.state.callingState$.subscribe((state) => { if (state === "left" && S === mine && !mine.leaving) removed(); }),
  );
  for (const type of ["call.kicked_user", "call.blocked_user"]) {
    const off = call.on(type, (event) => { if (event.user?.id === join.user.id && S === mine && !mine.leaving) removed(); });
    mine.unsub.push({ unsubscribe: off });
  }

  const g = options.goal !== undefined ? { text: options.goal, done: savedGoal().text === options.goal ? !!savedGoal().done : false } : savedGoal();
  el.goal.value = g.text || "";
  setGoalDone(!!g.done && !!g.text);
  el.goalBox.classList.toggle("needs-goal", !el.goal.value.trim());
  if (g.text) store.set(goalKey(), JSON.stringify({ text: g.text, done: goalIsDone() }));

  tick();
  // Arriving mid-break is confusing without a word of explanation.
  const arrival = rhythm(Date.now() + mine.skew, mine.anchor);
  if (arrival.phase === "break" && !(mine.endsAt && Date.now() + mine.skew >= mine.endsAt)) {
    toast(`You arrived during the 10-minute break. The next focus block starts at ${fmtTime(new Date(Date.now() + arrival.secondsLeft * 1000))}.`);
  }
  mine.clock = setInterval(tick, 1000);
  beat();
  mine.beats = setInterval(beat, BEAT_MS);
}

// ---------- who is here
async function beat() {
  const mine = S;
  if (!mine) return;
  let state;
  try { state = await rpc("heartbeat", { p_room: mine.room.room_id, p_goal: el.goal.value.trim() || null, p_done: goalIsDone() }); }
  catch { return; }
  if (S !== mine || mine.leaving) return;
  if (state.gone) {
    if (state.reason === "paused") exitRoom("Your account is paused for now. Email hello@prerounds.org if you think this is a mistake.");
    else if (state.reason === "ended") exitRoom("This room has ended. Nice work.");
    else removed();
    return;
  }
  mine.mates = new Map(state.mates.map((m) => [`m_${m.id}`, m]));
  mine.hidden = new Set(state.hidden.map((id) => `m_${id}`));
  mine.canRemove = !!state.can_remove;
  renderTiles(mine.call.state.participants);
}

// The video library can announce a change while we are still drawing the last one (binding a video
// element does this). Never draw twice at once: finish the current pass, then draw the newest list.
let drawing = false;
let queued = null;
function renderTiles(participants) {
  if (drawing) { queued = participants; return; }
  drawing = true;
  try {
    drawTiles(participants);
    for (let i = 0; queued && i < 20; i++) { const next = queued; queued = null; drawTiles(next); }
  } finally {
    drawing = false;
    queued = null;
  }
}

function drawTiles(participants) {
  const mine = S;
  if (!mine) return;
  const { call, mic } = mine;
  const seen = new Set();
  let shown = 0;
  for (const p of participants) {
    if (!p.isLocalParticipant && mine.hidden.has(p.userId)) continue;
    seen.add(p.sessionId);
    shown++;
    let entry = mine.tiles.get(p.sessionId);
    if (!entry) {
      const tile = document.createElement("div");
      tile.className = "sh-tile";
      tile.innerHTML = `
        <video playsinline muted autoplay></video>
        <span class="sh-initial" aria-hidden="true"></span>
        <span class="nm"><span class="nm-text"></span><span class="nm-badge" title="Founding member" hidden>★</span><span class="nm-stage" hidden></span></span>
        <span class="sh-tile-goal" hidden></span>
        <div class="sh-tile-actions"></div>`;
      // Register the tile first, then connect the video, so a change announced mid-way finds it.
      entry = { el: tile, unbind: [] };
      mine.tiles.set(p.sessionId, entry);
      if (p.isLocalParticipant) el.tiles.prepend(tile); else el.tiles.append(tile);
      if (!p.isLocalParticipant) addActions(tile, p);
      entry.unbind.push(call.bindVideoElement(tile.querySelector("video"), p.sessionId, "videoTrack"));
      if (!p.isLocalParticipant && mic !== "never") {
        const audio = document.createElement("audio");
        audio.autoplay = true;
        tile.append(audio);
        entry.unbind.push(call.bindAudioElement(audio, p.sessionId));
      }
    }
    const mate = mine.mates.get(p.userId);
    const name = mate?.name || p.name || "Member";
    const t = entry.el;
    t.querySelector(".nm-text").textContent = p.isLocalParticipant ? `You (${name})` : name;
    t.querySelector(".nm-badge").hidden = !mate?.founding;
    const stage = t.querySelector(".nm-stage");
    const label = mate?.host ? "Host" : mate?.lead ? "Lead" : STAGE_SHORT[mate?.stage] || "";
    stage.hidden = !label;
    stage.textContent = label;
    t.querySelector(".sh-initial").textContent = name.trim().charAt(0).toUpperCase() || "?";
    t.classList.toggle("no-video", !(p.publishedTracks || []).includes(VIDEO_TRACK));
    t.classList.toggle("is-me", !!p.isLocalParticipant);
    t.classList.toggle("speaking", !!p.isSpeaking && mic !== "never");
    const remove = t.querySelector("[data-remove]");
    if (remove) remove.hidden = !mine.canRemove;
    if (!p.isLocalParticipant) {
      const pill = t.querySelector(".sh-tile-goal");
      pill.hidden = !mate?.goal;
      pill.textContent = mate?.goal ? `${mate.done ? "✓ " : ""}${mate.goal}` : "";
    }
  }
  for (const [id, entry] of mine.tiles) {
    if (!seen.has(id)) {
      mine.tiles.delete(id);
      entry.el.remove();
      entry.unbind.forEach((u) => { try { u?.(); } catch { /* ignore */ } });
    }
  }
  // Someone new sat down: fetch their name, stage and goal right away instead of waiting for the next beat.
  if (participants.some((p) => !p.isLocalParticipant && !mine.mates.has(p.userId) && !mine.hidden.has(p.userId)) && Date.now() - (mine.lastLookup || 0) > 3000) {
    mine.lastLookup = Date.now();
    setTimeout(beat, 800);
  }
  el.empty.hidden = shown > 1;
  el.empty.textContent = mine.room.kind === "table" ? "You're the first one at this table. Others are seated with you as they arrive."
    : mine.room.kind === "hall" ? "You're the first one here. Others will appear as they join."
    : "Waiting for the others to arrive.";
  el.tiles.dataset.count = String(Math.min(shown, 9));
  renderMyGoal();
}

function addActions(tile, p) {
  const actions = tile.querySelector(".sh-tile-actions");
  const memberId = p.userId.replace(/^m_/, "");
  const nameOf = () => S?.mates.get(p.userId)?.name || p.name || "this member";
  const button = (text, cls, fn) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = text; if (cls) b.className = cls;
    b.addEventListener("click", () => fn(b));
    actions.append(b);
    return b;
  };
  button("Report", "", () => openReport(memberId, nameOf()));
  button("Block", "", async (b) => {
    b.disabled = true;
    try {
      const out = await api("block", { user: memberId });
      if (out.leave) return exitRoom("You've left that room. You won't be seated or matched with that member again.");
      S?.hidden.add(p.userId);
      if (S) renderTiles(S.call.state.participants);
      toast(`${nameOf()} is blocked. You won't be seated or matched together again.`);
    } catch (err) { b.disabled = false; toast(err.message); }
  });
  const remove = button("Remove", "danger", async (b) => {
    b.disabled = true;
    try { await api("remove", { user: memberId, room_id: S.room.room_id }); toast(`${nameOf()} was removed.`); }
    catch (err) { b.disabled = false; toast(err.message); }
  });
  remove.dataset.remove = "";
  remove.hidden = !S?.canRemove;
}

// ---------- the shared timer and microphones
function tick() {
  const mine = S;
  if (!mine) return;
  const now = Date.now() + mine.skew;
  const r = rhythm(now, mine.anchor);
  if (mine.endsAt && now >= mine.endsAt) {
    el.block.textContent = "Session complete";
    el.timer.textContent = "Wrap up";
    if (!mine.endNoted) { mine.endNoted = true; toast("That's the session. Nice work. The room closes in a few minutes."); }
  } else {
    // Say what is happening now and what comes next, so the countdown explains itself.
    el.block.textContent = r.phase === "focus" ? "Focus time" : r.phase === "break" ? "Break time" : "Starting soon";
    el.timer.textContent = r.phase === "focus" ? `Break in ${fmtClock(r.secondsLeft)}`
      : r.phase === "break" ? `Focus starts in ${fmtClock(r.secondsLeft)}` : fmtClock(r.secondsLeft);
  }
  if (mine.lastPhase && r.phase !== mine.lastPhase && !(mine.endsAt && now >= mine.endsAt)) {
    const goal = el.goal.value.trim();
    toast(r.phase === "break"
      ? (goal ? `Break time. 10 minutes. How's "${goal}" going?` : "Break time. 10 minutes. Stretch and look away from the screen.")
      : mine.mic === "open" && mine.call.microphone.state.status === "enabled" ? "New focus block. 50 minutes. Your microphone is still on."
      : "New focus block. 50 minutes. You've got this.");
  }
  mine.lastPhase = r.phase;

  if (mine.mic === "never") return;
  const open = mine.mic === "open" ? true : mine.mic === "checkin" ? (r.phase !== "focus" || r.checkin) : r.phase !== "focus";
  if (open !== mine.micOpen) {
    const first = mine.micOpen === null;
    mine.micOpen = open;
    el.mic.disabled = !open;
    el.mic.title = open ? "" : mine.mic === "checkin" ? "Microphones open at the start of each block and during breaks." : "Microphones open during breaks.";
    if (!open) {
      mine.call.microphone.disable().catch(() => {});
      if (!first) toast("Focus time. Microphones are off.");
    }
  }
}

el.camera.addEventListener("click", async () => {
  try { await S?.call.camera.toggle(); } catch { toast("Couldn't access your camera."); }
});
el.mic.addEventListener("click", async () => {
  if (!S || !S.micOpen) return;
  try { await S.call.microphone.toggle(); } catch { toast("Couldn't access your microphone. Allow microphone access in your browser."); }
});

// ---------- goal (shown to the people at your table)
const goalIsDone = () => el.goalDone.getAttribute("aria-pressed") === "true" && !!el.goal.value.trim();
function setGoalDone(done) {
  el.goalDone.setAttribute("aria-pressed", String(done));
  el.goalDone.textContent = done ? "Done ✓" : "Mark done";
}
function renderMyGoal() {
  const me = S && [...S.tiles.values()].find((t) => t.el.classList.contains("is-me"));
  if (!me) return;
  const text = el.goal.value.trim();
  const pill = me.el.querySelector(".sh-tile-goal");
  pill.hidden = !text;
  pill.textContent = (goalIsDone() ? "✓ " : "") + text;
}
let goalTimer = null;
function saveGoal() {
  el.goalBox.classList.toggle("needs-goal", !el.goal.value.trim());
  store.set(goalKey(), JSON.stringify({ text: el.goal.value.trim(), done: goalIsDone() }));
  renderMyGoal();
  clearTimeout(goalTimer);
  goalTimer = setTimeout(beat, 1500);
}
el.goal.addEventListener("input", saveGoal);
el.goalDone.addEventListener("click", () => { setGoalDone(el.goalDone.getAttribute("aria-pressed") !== "true"); saveGoal(); });

// ---------- report
let reporting = null;
function openReport(memberId, name) {
  reporting = { memberId, name };
  el.reportName.textContent = name;
  el.reportBlock.checked = true;
  el.report.hidden = false;
  el.report.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
$("[data-report-cancel]").addEventListener("click", () => { el.report.hidden = true; reporting = null; });
$("[data-report-send]").addEventListener("click", async (e) => {
  if (!reporting || !S) return;
  const send = e.currentTarget;
  send.disabled = true;
  const target = reporting;
  try {
    const out = await api("report", { user: target.memberId, reason: el.reportReason.value, room_id: S.room.room_id, block: el.reportBlock.checked });
    el.report.hidden = true;
    reporting = null;
    if (out.leave) { exitRoom("Report sent. You've left that room and won't be matched with that member again."); return; }
    if (el.reportBlock.checked && S) { S.hidden.add(`m_${target.memberId}`); renderTiles(S.call.state.participants); }
    toast("Report sent. Thank you. We review every report.");
  } catch (err) {
    toast(`${err.message} You can also email hello@prerounds.org.`);
  } finally {
    send.disabled = false;
  }
});

// ---------- moving and leaving
el.move.addEventListener("click", async () => {
  if (!S || S.room.kind !== "table") return;
  el.move.disabled = true;
  try { await reseat("You're at a new table."); } catch (err) { toast(err.message); } finally { el.move.disabled = false; }
});
el.leave.addEventListener("click", () => exitRoom("You've left the room. See you next time."));

async function reseat(message) {
  const mine = S;
  const next = await api("sit", { floor: mine.room.floor, avoid: mine.room.room_id });
  const options = { ...mine.options, goal: el.goal.value.trim(), cameraOff: mine.options.cameraOff || mine.call.camera.state.status !== "enabled", moves: mine.moves };
  await teardown(mine);
  await openRoom(next, options);
  toast(message);
}

// We were dropped from the video room (blocked by someone at the table, removed, or the connection ended).
async function removed() {
  const mine = S;
  if (!mine || mine.leaving) return;
  if (mine.room.kind !== "table") return exitRoom("You're no longer in that room.");
  mine.leaving = true;
  // If the account was paused, say so instead of looking for another table.
  const profile = await rpc("my_profile").catch(() => null);
  if (profile?.suspended_until) return exitRoom("Your account is paused for now. Email hello@prerounds.org if you think this is a mistake.");
  const recent = mine.moves.filter((t) => Date.now() - t < 120000);
  if (recent.length >= 2) return exitRoom("You've left the table. You can sit down again from the floor directory.");
  mine.moves.push(Date.now());
  try { await reseat("You've been moved to another table."); }
  catch (err) { S = mine; mine.leaving = false; await exitRoom(err.message); }
}

async function teardown(mine) {
  mine.leaving = true;
  clearInterval(mine.clock);
  clearInterval(mine.beats);
  clearTimeout(goalTimer);
  mine.unsub.forEach((u) => { try { u.unsubscribe?.(); } catch { /* ignore */ } });
  for (const entry of mine.tiles.values()) { entry.el.remove(); entry.unbind.forEach((u) => { try { u?.(); } catch { /* ignore */ } }); }
  mine.tiles.clear();
  el.tiles.replaceChildren();
  try { if (mine.call.state.callingState !== "left") await mine.call.leave(); } catch { /* ignore */ }
  try { await mine.client.disconnectUser(); } catch { /* ignore */ }
  if (S === mine) S = null;
}

export async function exitRoom(message) {
  const mine = S;
  if (!mine) return;
  const minutes = Math.round((Date.now() - mine.startedAt) / 60000);
  await teardown(mine);
  rpc("leave_room").catch(() => {});
  el.room.hidden = true;
  el.report.hidden = true;
  document.body.classList.remove("in-room");
  mine.options.onExit?.({ minutes, message: message || "" });
}

window.addEventListener("beforeunload", () => { try { S?.call.leave(); } catch { /* ignore */ } });
