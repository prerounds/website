// Seats a signed-in member in a room and issues their private video pass.
// Also carries out block, report and remove, because those may need to drop someone from a video room.
//
// Every decision about who may sit where is made in the database, acting as the signed-in member
// (see db/001_member_area.sql). This function only adds the part that needs the video secret.
//
// Environment variables (set in Vercel, never in code):
//   STREAM_API_KEY     Stream app key (public)
//   STREAM_API_SECRET  Stream app secret (private)
import { StreamClient } from "@stream-io/node-sdk";
import { openSession, floorsOpen } from "../study-schedule.js";
import { SUPABASE_URL, SUPABASE_KEY } from "../lib/server.js";

const SYSTEM_USER = "prerounds";

// What a member may do in each kind of room. Quiet rooms cannot send sound at all.
const ROOM_TYPES = {
  pr_quiet: ["join-call", "read-call", "send-video"],
  pr_talk: ["join-call", "read-call", "send-video", "send-audio"],
};
const TYPE_SETTINGS = {
  audio: { default_device: "speaker", mic_default_on: false, speaker_default_on: true, access_request_enabled: false },
  video: { enabled: true, camera_default_on: true, access_request_enabled: false, target_resolution: { width: 640, height: 480, bitrate: 800000 } },
  screensharing: { enabled: false, access_request_enabled: false },
  recording: { mode: "disabled" },
  transcription: { mode: "disabled", closed_caption_mode: "disabled" },
};

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Run a database function as the signed-in member.
async function rpcAs(auth, fn, args = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (res.ok) return data;
  if (res.status === 401 || data?.code === "PGRST301" || data?.code === "PGRST303") throw new Problem(401, "Your sign-in expired. Please sign in again.");
  if (data?.code === "P0001" && data.message) throw new Problem(400, data.message);
  if (res.status === 404 || data?.code === "PGRST202") throw new Problem(503, "The study rooms aren't set up yet.");
  console.error("Database call failed:", fn, res.status, text.slice(0, 300));
  throw new Problem(502, "Something went wrong on our side. Please try again in a minute.");
}

async function ensureRoomTypes(stream) {
  const { call_types: existing = {} } = await stream.video.listCallTypes();
  for (const [name, grants] of Object.entries(ROOM_TYPES)) {
    const body = { grants: { user: grants }, settings: TYPE_SETTINGS };
    if (!existing[name]) await stream.video.createCallType({ name, ...body });
    // Always follow with an update, so the member permissions are exactly the list above.
    await stream.video.updateCallType({ name, ...body });
  }
}

// What the video service has on file for our room types (for the host's setup check).
async function describeRoomTypes(stream) {
  const { call_types: types = {} } = await stream.video.listCallTypes();
  return Object.fromEntries(Object.keys(ROOM_TYPES).map((name) => [name, types[name] ? {
    user: types[name].grants?.user || null,
    roles: Object.keys(types[name].grants || {}),
    recording: types[name].settings?.recording?.mode,
    screensharing: types[name].settings?.screensharing?.enabled,
    mic_default_on: types[name].settings?.audio?.mic_default_on,
    target: types[name].settings?.video?.target_resolution,
  } : null]));
}

// Open (or reuse) the video room for this seat and issue a pass that works for this room only.
async function issuePass(stream, me, room, seconds) {
  const [type, id] = room.cid.split(":");
  const userId = `m_${me.id}`;
  const name = me.name || "Member";
  try {
    await stream.upsertUsers([
      { id: userId, name, role: "user" },
      { id: SYSTEM_USER, name: "PreRounds", role: "user" },
    ]);
    const call = stream.video.call(type, id);
    const open = () => call.getOrCreate({
      data: { created_by_id: SYSTEM_USER, settings_override: { limits: { max_participants: room.capacity + 2 } } },
    });
    let info;
    try { info = await open(); }
    catch { await ensureRoomTypes(stream); info = await open(); }
    // A member removed from this table earlier may sit here again once the database allows it.
    if (info?.call?.blocked_user_ids?.includes(userId)) await call.unblockUser({ user_id: userId });
  } catch (err) {
    console.error("Stream setup failed:", err?.message || err);
    throw new Problem(502, "The video room isn't reachable right now. Please try again in a minute.");
  }
  const token = stream.generateCallToken({ user_id: userId, call_cids: [room.cid], validity_in_seconds: Math.max(600, Math.round(seconds)) });
  return { token, user: { id: userId, name }, call: { type, id } };
}

// Drop someone from a video room and keep them from walking back in with an old pass.
async function drop(stream, kick) {
  if (!kick?.cid || !kick?.user) return;
  const [type, id] = kick.cid.split(":");
  const call = stream.video.call(type, id);
  try { await call.blockUser({ user_id: kick.user }); } catch (err) { console.error("Block in room failed:", err?.message || err); }
  try { await call.kickUser({ user_id: kick.user, block: true, kicked_by_id: SYSTEM_USER }); } catch { /* already gone */ }
}

const uuid = (v) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
const int = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });

  const { STREAM_API_KEY, STREAM_API_SECRET } = process.env;
  if (!STREAM_API_KEY || !STREAM_API_SECRET) return res.status(503).json({ error: "The study rooms aren't set up yet." });

  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return res.status(401).json({ error: "Please sign in first." });

  let body = {};
  try { body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}; } catch { /* keep {} */ }
  const action = String(body.action || "");
  const stream = new StreamClient(STREAM_API_KEY, STREAM_API_SECRET);

  try {
    // ----- sitting down: returns a pass for exactly one room
    if (action === "sit" || action === "hall" || action === "enter") {
      const me = await rpcAs(auth, "my_profile");
      let room, seconds, session = null;
      if (action === "sit") {
        if (!floorsOpen() && !me.host) throw new Problem(403, "The floors are closed right now.");
        room = await rpcAs(auth, "sit_down", { p_floor: String(body.floor || ""), p_avoid: int(body.avoid) });
        seconds = 8 * 3600;
      } else if (action === "hall") {
        const open = openSession();
        if (!open && !me.host) throw new Problem(403, "The Study Hall is closed right now.");
        room = await rpcAs(auth, "enter_hall");
        seconds = (open ? open.minutesLeft + 30 : 180) * 60;
        if (open) session = { label: open.label, start: open.start, end: open.end, minutesLeft: open.minutesLeft };
      } else {
        room = await rpcAs(auth, "enter_room", { p_room: int(body.room_id) });
        seconds = (new Date(room.ends_at).getTime() - Date.now()) / 1000 + 15 * 60;
      }
      const pass = await issuePass(stream, me, room, seconds);
      return res.status(200).json({ apiKey: STREAM_API_KEY, ...pass, room, session, isHost: !!me.host, now: Date.now() });
    }

    // ----- safety actions
    if (action === "block") {
      const out = await rpcAs(auth, "block_member", { p_user: uuid(body.user) });
      await drop(stream, out.kick);
      return res.status(200).json({ ok: true, leave: !!out.leave });
    }
    if (action === "report") {
      const out = await rpcAs(auth, "report_member", {
        p_user: uuid(body.user), p_reason: String(body.reason || "").slice(0, 200), p_room: int(body.room_id), p_block: body.block !== false,
      });
      await drop(stream, out.kick);
      return res.status(200).json({ ok: true, leave: !!out.leave });
    }
    if (action === "remove") {
      const out = await rpcAs(auth, "remove_member", { p_user: uuid(body.user), p_room: int(body.room_id), p_pause_days: int(body.pause_days) || 0 });
      await drop(stream, out.kick);
      return res.status(200).json({ ok: true });
    }
    if (action === "pause") {
      const out = await rpcAs(auth, "host_pause", { p_user: uuid(body.user), p_days: int(body.days) || 0 });
      await drop(stream, out.kick);
      return res.status(200).json({ ok: true, paused: !!out.paused });
    }
    if (action === "setup") {
      const me = await rpcAs(auth, "my_profile");
      if (!me.host) throw new Problem(403, "Only the host can do that.");
      await ensureRoomTypes(stream);
      return res.status(200).json({ ok: true, types: await describeRoomTypes(stream) });
    }
    return res.status(400).json({ error: "Unknown action." });
  } catch (err) {
    if (err instanceof Problem) return res.status(err.status).json({ error: err.message });
    console.error("Room function failed:", err?.message || err);
    return res.status(500).json({ error: "Something went wrong on our side. Please try again in a minute." });
  }
}
