import { makeDb, member, rpc, rpcErr } from "./harness.mjs";

const db = await makeDb();
let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) pass++; else { fail++; console.log("FAIL:", name, extra !== undefined ? JSON.stringify(extra) : ""); } };
const sql = async (q, p) => (await db.query(q, p)).rows;
const ready = async (who, name, extra = {}) => rpc(db, who, "save_profile", { p: { name, agree: true, ...extra } });

// ---------- A. profiles
await db.query(`insert into waitlist (first_name, email, stage, source, preferences) values
  ('Lana', 'lana@x.org', 'postbacc', 'builder', '{"noise":"Collaborative floor","format":"Pod of 2–4","hours":["Evening","Late night"],"match":"Same gender only"}')`);
const lana = await member(db, "lana@x.org");
let p = await rpc(db, lana, "my_profile");
ok(p.name === "Lana" && p.stage === "postbacc" && p.prefs.noise === "collab" && p.prefs.format === "pod" && p.prefs.match === "same"
   && JSON.stringify(p.prefs.hours) === '["evening","late"]' && p.founding === true && p.host === false && p.agreed === false, "waitlist seeds profile", p);
const host = await member(db, "hello@prerounds.org");
p = await rpc(db, host, "my_profile");
ok(p.host === true && p.name === null, "host email becomes host", p);
const a = await member(db, "a@x.org"), b = await member(db, "b@x.org"), c = await member(db, "c@x.org");
ok(/Add the name|Set up your profile/.test(await rpcErr(db, a, "sit_down", { p_floor: "quiet" })), "cannot sit without a profile");
await rpc(db, a, "save_profile", { p: { name: "  Ava<script> ", stage: "gap_year", prefs: { noise: "quiet", format: "bogus", hours: ["day", "nope"], match: "anyone" }, tz: "America/Chicago" } });
p = await rpc(db, a, "my_profile");
ok(p.name === "Avascript" && p.prefs.format === undefined && JSON.stringify(p.prefs.hours) === '["day"]', "profile input is cleaned", p);
ok(/18 or older/.test(await rpcErr(db, a, "sit_down", { p_floor: "quiet" })), "cannot sit before agreeing to rules");
await ready(a, "Ava"); await ready(b, "Ben"); await ready(c, "Cam"); await ready(host, "D.A.");
p = await rpc(db, a, "save_profile", { p: { name: "Ava" } });
ok(p.stage === "gap_year" && p.tz === "America/Chicago" && p.agreed === true, "partial save keeps other fields", p);

// ---------- B. tables fill up to six, then a new table opens
let ra = await rpc(db, a, "sit_down", { p_floor: "quiet" });
ok(ra.label === "Table 1" && ra.cid === `pr_quiet:quiet-t${ra.room_id}` && ra.capacity === 6, "first member gets Table 1", ra);
let rb = await rpc(db, b, "sit_down", { p_floor: "quiet" });
ok(rb.room_id === ra.room_id, "second member joins the same table");
const extra = [];
for (let i = 0; i < 5; i++) { const m = await member(db, `e${i}@x.org`); await ready(m, `E${i}`); extra.push(m); }
const seats = [];
for (const m of extra) seats.push((await rpc(db, m, "sit_down", { p_floor: "quiet" })).label);
ok(seats.slice(0, 4).every((l) => l === "Table 1") && seats[4] === "Table 2", "seventh member opens Table 2", seats);
let counts = await rpc(db, null, "floor_counts");
ok(counts.quiet === 7 && counts.collab === 0, "public floor counts", counts);
let rc = await rpc(db, c, "sit_down", { p_floor: "collab" });
ok(rc.cid.startsWith("pr_talk:collab-t") && rc.label === "Table 1", "collab floor uses the talk room type", rc);
// moving tables
let moved = await rpc(db, extra[0], "sit_down", { p_floor: "quiet", p_avoid: ra.room_id });
ok(moved.label === "Table 2", "move to another table", moved);
ok((await sql("select count(*)::int n from presence where user_id = $1", [extra[0].id]))[0].n === 1, "one seat per member");

// ---------- E. heartbeat, goals, who is at the table
let hb = await rpc(db, a, "heartbeat", { p_room: ra.room_id, p_goal: "Finish 2 CARS passages", p_done: false });
ok(hb.mates.length === 5 && hb.mates.find((m) => m.id === a.id).goal === "Finish 2 CARS passages" && hb.can_remove === false, "heartbeat lists tablemates and goal", hb.mates.length);
hb = await rpc(db, host, "sit_down", { p_floor: "quiet" });
hb = await rpc(db, host, "heartbeat", { p_room: hb.room_id });
ok(hb.can_remove === true && hb.mates.some((m) => m.host), "host can remove and is marked host");
ok((await rpc(db, b, "heartbeat", { p_room: 99999 })).gone === true, "heartbeat for a room you're not in says gone");

// ---------- D. blocking
let blk = await rpc(db, a, "block_member", { p_user: b.id });
ok(blk.kick && blk.kick.cid === ra.cid && blk.kick.user === `m_${b.id}` && blk.leave === false, "block removes them from your table", blk);
ok((await rpc(db, b, "heartbeat", { p_room: ra.room_id })).gone === true, "blocked member is told they moved");
rb = await rpc(db, b, "sit_down", { p_floor: "quiet" });
ok(rb.room_id !== ra.room_id, "blocked member is seated elsewhere", rb.label);
hb = await rpc(db, a, "heartbeat", { p_room: ra.room_id });
ok(!hb.mates.some((m) => m.id === b.id), "blocker no longer sees them");
ok((await rpc(db, a, "my_blocks")).length === 1, "my_blocks lists them");
ok(/another member/.test(await rpcErr(db, a, "block_member", { p_user: a.id })), "cannot block yourself");

// ---------- C. same-gender tables
const w1 = await member(db, "w1@x.org"), w2 = await member(db, "w2@x.org"), m1 = await member(db, "m1@x.org"), n1 = await member(db, "n1@x.org");
await ready(w1, "W1", { gender: "woman", prefs: { match: "same" } });
await ready(w2, "W2", { gender: "woman", prefs: { match: "anyone" } });
await ready(m1, "M1", { gender: "man", prefs: { match: "anyone" } });
await ready(n1, "N1", { prefs: { match: "same" } });
ok(/add your gender/.test(await rpcErr(db, n1, "sit_down", { p_floor: "social" })), "same-gender needs a stated gender");
const tw1 = await rpc(db, w1, "sit_down", { p_floor: "social" });
ok(tw1.only_gender === "woman", "same-gender member's table is marked", tw1);
const tm1 = await rpc(db, m1, "sit_down", { p_floor: "social" });
ok(tm1.room_id !== tw1.room_id && tm1.only_gender === null, "a man is not seated at a women-only table", tm1);
const tw2 = await rpc(db, w2, "sit_down", { p_floor: "social" });
ok(tw2.room_id === tw1.room_id || tw2.room_id === tm1.room_id, "a woman open to anyone may sit at either table");
await rpc(db, w1, "leave_room"); await rpc(db, w2, "leave_room"); await rpc(db, m1, "leave_room");
const tm1b = await rpc(db, m1, "sit_down", { p_floor: "social" });
ok(tm1b.only_gender === null, "an emptied women-only table is reset for the next person", tm1b);
await rpc(db, m1, "leave_room");

// ---------- stale seats expire
await db.query("update presence set last_seen = now() - interval '10 minutes' where user_id = $1", [c.id]);
counts = await rpc(db, null, "floor_counts");
ok(counts.collab === 0, "stale seats don't count", counts);

// ---------- F. booked rooms and matching
const hour = (h) => { const d = new Date(Date.now() + h * 3600e3); d.setMinutes(0, 0, 0); return d.toISOString(); };
const T = hour(3);
let bk = await rpc(db, a, "book_room", { p_start: T, p_minutes: 60, p_kind: "partner", p_floor: "quiet" });
ok(bk.matched === false && bk.members === 1 && bk.room.capacity === 2 && bk.room.cid.startsWith("pr_quiet:quiet-r"), "first booking opens a room", bk);
ok(/already have a room/.test(await rpcErr(db, a, "book_room", { p_start: T, p_minutes: 120, p_kind: "pod", p_floor: "quiet" })), "no double booking");
let bkb = await rpc(db, b, "book_room", { p_start: T, p_minutes: 60, p_kind: "partner", p_floor: "quiet" });
ok(bkb.matched === false && bkb.room.room_id !== bk.room.room_id, "blocked pair is never matched", bkb);
let bkc = await rpc(db, c, "book_room", { p_start: T, p_minutes: 60, p_kind: "partner", p_floor: "quiet" });
ok(bkc.matched === true && bkc.members === 2, "third member is matched into an open room", bkc);
const cPartner = bkc.room.room_id;
let bke = await rpc(db, extra[1], "book_room", { p_start: T, p_minutes: 60, p_kind: "partner", p_floor: "quiet" });
ok(bke.matched === true && bke.room.room_id !== cPartner, "full rooms are skipped; next open room is used", bke);
ok(/hour or the half hour/.test(await rpcErr(db, c, "book_room", { p_start: new Date(Date.now() + 5 * 3600e3 + 7 * 60e3).toISOString().replace(/:\d\d\.\d+Z/, ":00.000Z").replace(/T(\d\d):\d\d/, "T$1:07"), p_minutes: 60, p_kind: "pod", p_floor: "quiet" })), "odd start times are rejected");
ok(/next two weeks/.test(await rpcErr(db, c, "book_room", { p_start: hour(24 * 20), p_minutes: 60, p_kind: "pod", p_floor: "quiet" })), "too far ahead is rejected");
// stage preference: two open pods, member should land with the same stage
const s1 = await member(db, "s1@x.org"), s2 = await member(db, "s2@x.org"), s3 = await member(db, "s3@x.org");
await ready(s1, "S1", { stage: "undergrad" }); await ready(s2, "S2", { stage: "postbacc" }); await ready(s3, "S3", { stage: "postbacc" });
const T2 = hour(5);
const p1 = await rpc(db, s1, "book_room", { p_start: T2, p_minutes: 120, p_kind: "pod", p_floor: "collab" });
await db.query("update rooms set private = true where id = $1", [p1.room.room_id]); // hide briefly so S2 opens a second pod
const p2 = await rpc(db, s2, "book_room", { p_start: T2, p_minutes: 120, p_kind: "pod", p_floor: "collab" });
await db.query("update rooms set private = false where id = $1", [p1.room.room_id]);
const p3 = await rpc(db, s3, "book_room", { p_start: T2, p_minutes: 120, p_kind: "pod", p_floor: "collab" });
ok(p3.matched && p3.room.room_id === p2.room.room_id, "matching prefers the same stage", [p1.room.room_id, p2.room.room_id, p3.room.room_id]);
let open = await rpc(db, c, "open_rooms");
ok(open.some((o) => o.kind === "pod" && o.taken === 2 && o.stages.includes("postbacc")) && !open.some((o) => o.kind === "partner" && o.taken === 2), "open_rooms lists rooms with free seats", open.length);
// same-gender booking
const T3 = hour(7);
const gw = await rpc(db, w1, "book_room", { p_start: T3, p_minutes: 60, p_kind: "group", p_floor: "social", p_same: true });
ok(gw.room.only_gender === "woman", "same-gender room is marked");
const gm = await rpc(db, m1, "book_room", { p_start: T3, p_minutes: 60, p_kind: "group", p_floor: "social" });
ok(gm.room.room_id !== gw.room.room_id, "a man is never matched into a women-only room");
const gw2 = await rpc(db, w2, "book_room", { p_start: T3, p_minutes: 60, p_kind: "group", p_floor: "social" });
ok(gw2.matched === true, "an open-to-anyone woman is matched somewhere", gw2.room.room_id);
ok(!(await rpc(db, m1, "open_rooms")).some((o) => o.same), "men don't see women-only rooms");
// private room with a code
const T4 = hour(9);
const pv = await rpc(db, a, "book_room", { p_start: T4, p_minutes: 60, p_kind: "pod", p_floor: "quiet", p_private: true, p_title: "Orgo crew" });
ok(/^[A-Z2-9]{7}$/.test(pv.code) && pv.room.label === "Orgo crew" && pv.room.private === true, "private room has a code and title", pv);
ok(/isn't available/.test(await rpcErr(db, b, "join_by_code", { p_code: pv.code })), "blocked member can't join by code");
const jc = await rpc(db, c, "join_by_code", { p_code: ` ${pv.code.toLowerCase()} ` });
ok(jc.room.room_id === pv.room.room_id, "join by code (any case, spaces)");
ok(/isn't valid/.test(await rpcErr(db, c, "join_by_code", { p_code: "NOPE123" })), "bad code is rejected");
let mine = await rpc(db, a, "my_bookings");
ok(mine.length === 2 && mine[0].starts_at < mine[1].starts_at && mine[1].lead === true && mine[1].code === pv.code && mine[1].members.length === 2, "my_bookings lists rooms in order with members", mine.map((m) => m.label));
mine = await rpc(db, c, "my_bookings");
ok(mine.find((m) => m.room_id === pv.room.room_id).lead === false, "guest is not the lead");
// entering
ok(/opens 5 minutes before/.test(await rpcErr(db, c, "enter_room", { p_room: cPartner })), "room is closed before its time");
ok(/don't have a seat/.test(await rpcErr(db, s1, "enter_room", { p_room: cPartner })), "no seat, no entry");
await db.query("update rooms set starts_at = now() - interval '2 minutes', ends_at = now() + interval '58 minutes' where id = $1", [cPartner]);
const er = await rpc(db, c, "enter_room", { p_room: cPartner });
ok(er.room_id === cPartner, "booked member can enter during the session");
await rpc(db, c, "heartbeat", { p_room: cPartner, p_goal: "Anki", p_done: true });
ok((await sql("select status from bookings where room_id = $1 and user_id = $2", [cPartner, c.id]))[0].status === "attended", "showing up marks the booking attended");
ok(/can't be cancelled/.test(await rpcErr(db, c, "cancel_booking", { p_room: cPartner })), "can't cancel once it started");
// cancel a future room: last one out deletes it
await rpc(db, b, "cancel_booking", { p_room: bkb.room.room_id });
const leftover = await sql("select count(*)::int n from rooms where id = $1", [bkb.room.room_id]);
ok(leftover[0].n === 1, "room stays while someone is still booked");
await rpc(db, extra[1], "cancel_booking", { p_room: bkb.room.room_id });
ok((await sql("select count(*)::int n from rooms where id = $1", [bkb.room.room_id]))[0].n === 0, "empty future room is removed");
// reliability: end the room; c attended, the first booker (a) did not
await db.query("update rooms set starts_at = now() - interval '65 minutes', ends_at = now() - interval '5 minutes' where id = $1", [cPartner]);
let prog = await rpc(db, a, "my_progress");
ok(prog.reliability.missed === 1 && prog.reliability.attended === 0 && prog.reliability.score === null, "missed booking counted, no score before 3", prog.reliability);
ok((await rpc(db, c, "heartbeat", { p_room: cPartner })).gone !== true, "grace period right after the end");
await db.query("update rooms set ends_at = now() - interval '11 minutes' where id = $1", [cPartner]);
ok((await rpc(db, c, "heartbeat", { p_room: cPartner })).reason === "ended", "room closes after it ends");
// lead removes a guest from a private room
const rm = await rpc(db, a, "remove_member", { p_user: c.id, p_room: pv.room.room_id });
ok(rm.removed && rm.kick === null, "lead can remove a guest (not present: nothing to kick)", rm);
ok(/isn't available/.test(await rpcErr(db, c, "join_by_code", { p_code: pv.code })), "removed guest can't rejoin");
ok(/Only the host/.test(await rpcErr(db, c, "remove_member", { p_user: a.id, p_room: pv.room.room_id })), "guests can't remove people");

// ---------- I. progress
await db.query(`insert into study_log (user_id, room_id, floor, kind, started_at, last_seen, goal, goal_done)
  select $1, 1, 'quiet', 'table', now() - (g || ' days')::interval - interval '90 minutes', now() - (g || ' days')::interval, 'Goal ' || g, g % 2 = 0
  from generate_series(0, 3) g`, [s1.id]);
prog = await rpc(db, s1, "my_progress");
ok(prog.total_minutes === 360 && prog.streak === 4 && prog.sessions === 4 && prog.goals_set === 4 && prog.goals_done === 2 && prog.weeks.length === 8 && prog.recent.length === 4,
   "progress totals, streak and weeks", { t: prog.total_minutes, s: prog.streak, w: prog.weeks.length });
ok(prog.weeks.reduce((n, w) => n + w.minutes, 0) === 360, "weekly minutes add up");
prog = await rpc(db, n1, "my_progress");
ok(prog.total_minutes === 0 && prog.streak === 0 && prog.recent.length === 0, "empty progress is all zeros");

// ---------- G. reports pause an account after two different reporters
const bad = await member(db, "bad@x.org"); await ready(bad, "Bad");
const tb = await rpc(db, bad, "sit_down", { p_floor: "quiet" });
let rp = await rpc(db, a, "report_member", { p_user: bad.id, p_reason: "Harassment", p_room: tb.room_id, p_block: false });
ok(rp.reported && rp.kick === null, "one report does not pause", rp);
rp = await rpc(db, extra[2], "report_member", { p_user: bad.id, p_reason: "Harassment", p_room: tb.room_id });
ok(rp.kick && rp.kick.user === `m_${bad.id}`, "second reporter pauses and removes them", rp);
ok(/paused/.test(await rpcErr(db, bad, "sit_down", { p_floor: "quiet" })), "paused member can't sit down");
ok((await rpc(db, bad, "my_profile")).suspended_until !== null, "profile shows the pause");
const rep = await sql("select reported_id, reason, room, reporter_email from reports order by created_at");
ok(rep.length === 2 && rep[0].reported_id === bad.id && rep[0].room.startsWith("pr_quiet:") && rep[0].reporter_email === "a@x.org", "reports are stored with details", rep[0]);
rp = await rpc(db, a, "report_member", { p_user: host.id, p_reason: "x", p_block: false });
await rpc(db, extra[2], "report_member", { p_user: host.id, p_reason: "x", p_block: false });
ok((await rpc(db, host, "my_profile")).suspended_until === null, "hosts are never auto-paused");

// ---------- J. host tools
let ov = await rpc(db, host, "host_overview");
ok(ov.reports.length === 4 && ov.paused.length === 1 && ov.members >= 15, "host overview", { r: ov.reports.length, p: ov.paused.length });
ok(/Only the host/.test(await rpcErr(db, a, "host_overview")), "members can't see the host overview");
await rpc(db, host, "host_pause", { p_user: bad.id, p_days: 0 });
ok((await rpc(db, bad, "sit_down", { p_floor: "quiet" })).label, "host can lift a pause");
const hk = await rpc(db, host, "remove_member", { p_user: bad.id, p_room: (await sql("select room_id from presence where user_id=$1", [bad.id]))[0].room_id, p_pause_days: 7 });
ok(hk.kick && /paused/.test(await rpcErr(db, bad, "sit_down", { p_floor: "quiet" })), "host can remove and pause");

// ---------- a host removal from a floor table holds for ten minutes
await rpc(db, host, "host_pause", { p_user: bad.id, p_days: 0 });
const tb2 = await rpc(db, bad, "sit_down", { p_floor: "collab" });
const hk2 = await rpc(db, host, "remove_member", { p_user: bad.id, p_room: tb2.room_id });
const until = (await sql("select extract(epoch from (suspended_until - now()))::int s from profiles where id = $1", [bad.id]))[0].s;
ok(hk2.kick && until > 500 && until <= 600 && /paused for now/.test(await rpcErr(db, bad, "sit_down", { p_floor: "collab" })), "host removal from a table pauses for ten minutes", until);
await rpc(db, host, "host_pause", { p_user: bad.id, p_days: 0 });

// ---------- hall
const hall = await rpc(db, a, "enter_hall");
ok(hall.kind === "hall" && hall.cid.startsWith("pr_talk:quiet-h") && hall.label === "Founding Study Hall", "hall room allows sound (members arrive muted)", hall);
await rpc(db, b, "enter_hall");
hb = await rpc(db, a, "heartbeat", { p_room: hall.room_id });
ok(hb.hidden.includes(b.id) && !hb.mates.some((m) => m.id === b.id), "in the hall, blocked members are hidden from each other", hb.hidden);

// ---------- blocking the owner of a private room: the blocker leaves
const T5 = hour(11);
const own = await rpc(db, s2, "book_room", { p_start: T5, p_minutes: 60, p_kind: "pod", p_floor: "quiet", p_private: true });
await rpc(db, s3, "join_by_code", { p_code: own.code });
blk = await rpc(db, s3, "block_member", { p_user: s2.id });
ok((await sql("select status from bookings where room_id=$1 and user_id=$2", [own.room.room_id, s3.id]))[0].status === "cancelled"
   && (await sql("select status from bookings where room_id=$1 and user_id=$2", [own.room.room_id, s2.id]))[0].status === "booked", "blocking a room's owner removes the blocker, not the owner");

// ---------- H. permissions
const tryAs = async (role, q) => { await db.exec(`set role ${role}`); try { await db.query(q); return "allowed"; } catch (e) { return "denied"; } finally { await db.exec("reset role"); } };
ok(await tryAs("authenticated", "select * from profiles") === "denied", "members can't read the profiles table directly");
ok(await tryAs("authenticated", "select * from presence") === "denied", "members can't read presence directly");
ok(await tryAs("authenticated", "update profiles set role = 'host'") === "denied", "members can't make themselves host");
ok(await tryAs("authenticated", `select pr_unseat('${a.id}', null, false)`) === "denied", "helper functions are not callable");
ok(await tryAs("authenticated", `select pr_seat('${a.id}', (select r from rooms r limit 1))`) === "denied", "seat helper is not callable");
ok(await tryAs("anon", "select my_profile()") === "denied", "visitors can't call member functions");
ok(await tryAs("anon", "select floor_counts()") === "allowed", "visitors can read the public counts");
ok(/sign in/.test(await rpcErr(db, null, "floor_counts").then(() => rpcErr(db, { id: null, email: "" }, "my_profile")) || ""), "no sign-in means no profile");

// ---------- hardening: no table rights for visitors or members, and a flood guard on sign-ups
const rights = await sql(`select count(*)::int n from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and (has_table_privilege('anon', c.oid, 'TRUNCATE') or has_table_privilege('authenticated', c.oid, 'TRUNCATE')
    or has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'DELETE'))`);
ok(rights[0].n === 0, "visitors and members hold no read, delete or truncate rights on any table", rights[0].n);
await db.query("insert into waitlist (email, stage, source) select 'flood' || g || '@x.org', 'other', 'test' from generate_series(1, 999) g");
let flood = null;
try { await db.query("insert into waitlist (email, stage, source) values ('one-too-many@x.org', 'other', 'test')"); } catch (e) { flood = e.message; }
ok(/busy right now/.test(flood || ""), "sign-up flood guard stops a script filling the table", flood);
ok(await tryAs("anon", "select pr_waitlist_guard()") === "denied", "the guard itself is not callable");

console.log(`\n${pass} passed, ${fail} failed`);
await db.close();
process.exit(fail ? 1 : 0);
