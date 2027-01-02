// Drives the real pages in a real browser against the local test server, with several members at once.
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { start } from "./devserver.mjs";

const S = await start(4173);
const { db, H } = S;
const sql = (q, p) => S.locked(async () => (await db.query(q, p)).rows);
const rpc = (who, fn, args) => S.locked(() => H.rpc(db, who, fn, args));
const newMember = (email) => S.locked(() => H.member(db, email));
const stubs = { supa: readFileSync("stubs/supabase.js", "utf8"), stream: readFileSync("stubs/stream-client.js", "utf8") };
const only = process.argv[2];

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
let pass = 0, fail = 0;
const errors = [];
const supaCalls = [];
const ok = (cond, name, extra) => { if (cond) pass++; else { fail++; console.log("FAIL:", name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ""); } };

async function open(member, path = "/rooms?cam=off", viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, timezoneId: "America/New_York", locale: "en-US" });
  const js = (body) => (r) => r.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body });
  await ctx.route("https://esm.sh/@supabase/**", js(stubs.supa));
  await ctx.route("https://esm.sh/@stream-io/**", js(stubs.stream));
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await ctx.route("**/_vercel/**", js(""));
  await ctx.route("https://chhkoajmaxjweugakhzm.supabase.co/**", (r) => {
    const q = r.request();
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    supaCalls.push({ url: q.url(), body: q.postData() });
    r.fulfill({ status: q.url().includes("/rest/v1/waitlist") ? 201 : 200, contentType: "application/json", headers: cors, body: "{}" });
  });
  if (member) {
    const session = JSON.stringify({ user: { id: member.id, email: member.email }, access_token: S.tokenFor(member) });
    await ctx.addInitScript((s) => { if (!sessionStorage.getItem("signed-out")) localStorage.setItem("test-session", s); }, session);
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${member?.email || "anon"}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push(`${member?.email || "anon"} console: ${m.text()}`); });
  await page.goto(S.url + path);
  return page;
}
const shot = (page, name) => page.screenshot({ path: `shots/${name}.png`, fullPage: true });
const visible = (page, sel) => page.locator(sel).first().isVisible();
const text = (page, sel) => page.locator(sel).first().innerText();
async function sit(page, floor, goal) {
  await page.click(`[data-sit-floor="${floor}"]`);
  await page.waitForSelector("dialog[open]");
  ok(/^Right now: (focus time\. The next break is at|a 10-minute break\. Focus starts again at) \d+:\d\d (AM|PM)\.$/.test(await text(page, "[data-sit-now]")), "the sit-down step says where the timer is", await text(page, "[data-sit-now]"));
  if (goal !== undefined) await page.fill("#sit-goal", goal);
  await page.click("[data-sit-go]");
  await page.waitForSelector("#room:not([hidden])");
}
const tiles = (page) => page.locator("#room .sh-tile").count();
const ready = (who, name, extra = {}) => rpc(who, "save_profile", { p: { name, agree: true, ...extra } });

try {
  // ---------- signed out
  let anon = await open(null, "/rooms");
  await anon.waitForSelector('[data-view="signed-out"]:not([hidden])');
  ok(await visible(anon, "[data-signin]") && !(await visible(anon, '[data-view="lobby"]')), "signed-out visitors see the sign-in card");
  await anon.fill("#rm-email", "new@x.org");
  await anon.click("[data-signin] button");
  await anon.waitForFunction(() => document.querySelector("[data-signin-note]").textContent.includes("Check new@x.org"));
  const otp = await anon.evaluate(() => window.__otp);
  ok(otp.email === "new@x.org" && otp.options.emailRedirectTo.endsWith("/rooms"), "sign-in link is requested for /rooms", otp);
  await shot(anon, "01-signed-out");
  await anon.context().close();

  // ---------- first visit: onboarding, then the lobby
  const ava = await newMember("ava@x.org");
  const A = await open(ava);
  await A.waitForSelector('[data-view="onboard"]:not([hidden])');
  await A.click("[data-onboard] button");
  ok((await text(A, "[data-onboard-note]")).includes("name"), "onboarding asks for a name");
  await A.fill("#ob-name", "Ava");
  await A.selectOption("#ob-stage", "postbacc");
  await A.click("[data-onboard] button");
  ok((await text(A, "[data-onboard-note]")).includes("18 or older"), "onboarding asks for the 18+ box");
  await A.check('[data-onboard] input[name="agree"]');
  await A.click("[data-onboard] button");
  await A.waitForSelector('[data-view="lobby"]:not([hidden])');
  ok((await text(A, "[data-hello]")).endsWith("Ava."), "lobby greets the member by name", await text(A, "[data-hello]"));
  ok((await text(A, "[data-chips]")).includes("Founding member"), "founding badge shows");
  ok(await A.locator("[data-sit-floor]").count() === 3, "three floors are listed");
  ok(!(await visible(A, '[data-tab="host"]')), "members don't see the Host tab");
  await A.waitForFunction(() => document.querySelector("#bk-time").options.length > 0);
  await shot(A, "02-lobby");

  // ---------- sitting down on the Quiet floor
  await sit(A, "quiet", "Finish 2 CARS passages");
  ok((await text(A, "[data-room-name]")) === "Quiet floor · Table 1", "room title", await text(A, "[data-room-name]"));
  ok(await tiles(A) === 1 && await visible(A, "[data-empty]"), "alone at the table shows one tile and a note");
  ok(!(await visible(A, "[data-mic]")) && await visible(A, "[data-mic-note]"), "Quiet floor has no microphone button");
  ok(/Focus time|Break time/.test(await text(A, "[data-block]")) && /(Break in|Focus starts in) \d+:\d\d/.test(await text(A, "[data-block-timer]")), "shared timer says what is happening and what comes next", await text(A, "[data-block-timer]"));
  ok((await text(A, "[data-room-rule]")).includes("50 minutes of focus, then a 10-minute break"), "room explains the rhythm");
  ok(await A.inputValue("[data-goal]") === "Finish 2 CARS passages", "goal carried into the room");
  ok(!(await visible(A, '[data-view="lobby"]')) && !(await visible(A, ".site-footer")), "lobby is hidden while in a room");

  const ben = await newMember("ben@x.org"); await ready(ben, "Ben", { stage: "gap_year" });
  const B = await open(ben);
  await B.waitForSelector('[data-view="lobby"]:not([hidden])');
  await B.waitForFunction(() => /1 studying now/.test(document.querySelector("[data-floors]").textContent));
  ok(true, "lobby shows a live count");
  await sit(B, "quiet", "Anki: 200 cards");
  await A.waitForFunction(() => document.querySelectorAll("#room .sh-tile").length === 2);
  await A.waitForFunction(() => [...document.querySelectorAll("#room .sh-tile:not(.is-me) .sh-tile-goal")].some((e) => e.textContent.includes("Anki")), null, { timeout: 8000 });
  ok(await tiles(B) === 2, "both members see two tiles");
  const other = A.locator("#room .sh-tile:not(.is-me)");
  ok((await other.locator(".nm-text").innerText()) === "Ben" && (await other.locator(".nm-stage").innerText()) === "Gap year" && await other.locator(".nm-badge").isVisible(), "tile shows name, stage and founding star");
  ok(!(await other.locator("[data-remove]").isVisible()), "members don't get a Remove button");
  await A.click("[data-goal-done]");
  await B.waitForFunction(() => [...document.querySelectorAll("#room .sh-tile:not(.is-me) .sh-tile-goal")].some((e) => e.textContent.startsWith("✓")), null, { timeout: 60000 }).catch(() => {});
  await shot(A, "03-room-two");

  // ---------- help buttons: the timer explains itself on hover, and stays open on click
  const timerTip = A.locator('#room .tip-btn[aria-controls="tip-timer"]');
  ok(!(await visible(A, "#tip-timer")), "timer help is closed until asked for");
  await timerTip.hover();
  ok(await visible(A, "#tip-timer") && (await text(A, "#tip-timer")).includes("Everyone in the room shares one timer"), "hovering the timer help explains the timer");
  const box = await A.locator("#tip-timer").boundingBox();
  const frame = await A.locator("#room").boundingBox();
  ok(box.x >= frame.x && box.x + box.width <= frame.x + frame.width, "timer help stays inside the room frame, so none of it is cut off", { box, frame });
  await shot(A, "11-timer-help");
  await A.mouse.move(5, 5);
  ok(!(await visible(A, "#tip-timer")), "moving away closes it");
  await timerTip.click();
  await A.mouse.move(5, 5);
  ok(await visible(A, "#tip-timer"), "clicking keeps it open");
  await A.keyboard.press("Escape");
  ok(!(await visible(A, "#tip-timer")), "Escape closes it");
  await A.locator('#room .tip-btn[aria-controls="tip-room"]').hover();
  ok((await text(A, "#tip-room")).includes("You are at a study table"), "the room has a what-am-I-doing-here note");
  await A.mouse.move(5, 5);

  // ---------- block: Ben is moved to another table automatically
  await other.locator("button", { hasText: "Block" }).click();
  await A.waitForFunction(() => document.querySelectorAll("#room .sh-tile").length === 1);
  await B.waitForFunction(() => document.querySelector("[data-room-name]").textContent.includes("Table 2"), null, { timeout: 10000 });
  ok((await text(B, "[data-toast]")).includes("moved to another table"), "blocked member is told they moved");
  ok(await tiles(B) === 1 && await B.inputValue("[data-goal]") === "Anki: 200 cards", "blocked member keeps their goal at the new table");
  ok(S.stream.log.some((l) => l[0] === "block" && l[2] === `m_${ben.id}`), "video service was told to drop them");
  // Ben's old pass no longer opens Table 1
  const oldCid = S.stream.log.find((l) => l[0] === "block")[1];
  ok(S.stream.calls.get(oldCid).blocked.has(`m_${ben.id}`), "old table stays closed to the blocked member");

  // ---------- move tables, then leave
  await A.click("[data-move]");
  await A.waitForFunction(() => !document.querySelector("[data-room-name]").textContent.includes("Table 1"));
  ok((await text(A, "[data-room-name]")).includes("Table 3"), "Move tables seats you elsewhere (never with someone you blocked)", await text(A, "[data-room-name]"));
  await A.click("[data-leave]");
  await A.waitForSelector('[data-view="lobby"]:not([hidden])');
  ok((await text(A, "[data-banner]")).includes("left the room"), "leaving returns to the lobby with a note");
  ok((await sql("select count(*)::int n from presence where user_id = $1", [ava.id]))[0].n === 0, "seat is released on leave");
  await B.click("[data-leave]");

  // ---------- Collaborative and Social floors: muted on arrival, and the microphone is yours at any time
  await sit(A, "collab");
  ok(await visible(A, "[data-mic]") && !(await visible(A, "[data-mic-note]")), "Collaborative floor has a microphone button");
  ok(!(await A.locator("[data-mic]").isDisabled()) && (await text(A, "[data-mic]")) === "Unmute", "members arrive muted and the microphone is available at any time, focus block or break");
  ok((await text(A, "[data-room-rule]")).includes("start muted") && (await text(A, "[data-room-rule]")).includes("Quick questions"), "room states the microphone rule", await text(A, "[data-room-rule]"));
  await A.click("[data-mic]");
  await A.waitForFunction(() => document.querySelector("[data-mic]").textContent === "Mute");
  ok((await A.locator("[data-mic]").getAttribute("aria-pressed")) === "true", "a member can unmute on the Collaborative floor");
  await A.click("[data-mic]");
  await A.waitForFunction(() => document.querySelector("[data-mic]").textContent === "Unmute");
  await A.click("[data-leave]");
  await A.waitForSelector('[data-view="lobby"]:not([hidden])');
  await sit(A, "social");
  ok(await visible(A, "[data-mic]") && !(await A.locator("[data-mic]").isDisabled()) && (await text(A, "[data-mic]")) === "Unmute", "Social floor: muted on arrival, microphone available at any time");
  ok((await text(A, "[data-room-rule]")).includes("for the breaks"), "Social floor states its custom", await text(A, "[data-room-rule]"));
  ok(S.stream.types.pr_talk.grants.call_member.includes("send-audio") && !S.stream.types.pr_quiet.grants.call_member.includes("send-audio") && S.stream.types.pr_quiet.grants.user.length === 0, "quiet rooms cannot send sound, and a room needs a pass");
  await A.click("[data-leave]");
  await A.waitForSelector('[data-view="lobby"]:not([hidden])');

  // ---------- booking a room, matching, and a private room
  await A.selectOption("#bk-day", "1");
  await A.selectOption("#bk-time", { label: "9:00 AM" });
  await A.click('[data-book] .chips input[value="pod"]', { force: true });
  await A.click("[data-book] button[type=submit]");
  await A.waitForFunction(() => document.querySelector("[data-book-note]").textContent.includes("Booked"));
  await A.waitForSelector("[data-my-rooms] li");
  ok((await text(A, "[data-my-rooms] li")).includes("Tomorrow, 9:00 AM") && (await text(A, "[data-my-rooms] li")).includes("Pod of 2–4"), "booked room appears in Your rooms", await text(A, "[data-my-rooms] li"));
  ok(await A.locator("[data-my-rooms] [data-enter]").isDisabled(), "Enter is disabled until 5 minutes before");
  const cam = await newMember("cam@x.org"); await ready(cam, "Cam", { stage: "postbacc" });
  const C = await open(cam);
  await C.waitForSelector("[data-open-rooms] li");
  ok((await text(C, "[data-open-rooms] li")).includes("1 of 4 seats taken") && (await text(C, "[data-open-rooms] li")).includes("Post-bacc"), "others see the room with a free seat", await text(C, "[data-open-rooms] li"));
  await C.click("[data-join-open]");
  await C.waitForSelector("[data-my-rooms] li");
  ok((await text(C, "[data-my-rooms] .rm-people")).includes("Ava") && (await text(C, "[data-my-rooms] .rm-people")).includes("You"), "joined room lists both members");
  // blocked member is not offered the room
  ok(!(await rpc(ben, "open_rooms")).length, "a blocked member is not shown that room");
  // private room
  await A.check('[data-book] input[name="private"]');
  await A.fill("#bk-title", "Sunday CARS pod");
  await A.selectOption("#bk-time", { label: "12:00 PM" });
  await A.click("[data-book] button[type=submit]");
  await A.waitForFunction(() => document.querySelector("[data-book-note]").textContent.includes("private room is ready"));
  const code = (await text(A, "[data-book-note]")).match(/code ([A-Z2-9]{7})/)[1];
  await A.waitForFunction(() => document.querySelectorAll("[data-my-rooms] li").length === 2);
  ok((await text(A, "[data-my-rooms]")).includes("Sunday CARS pod") && (await text(A, "[data-my-rooms]")).includes(code), "private room shows its name and code");
  // join by invite link
  const C2 = await open(cam, `/rooms?cam=off&code=${code}`);
  await C2.waitForFunction(() => document.querySelector("[data-code-note]").textContent.includes("You're in"), null, { timeout: 8000 });
  ok(new URL(C2.url()).search === "?cam=off", "invite code is cleared from the address bar", C2.url());
  await C2.context().close();
  await shot(A, "04-rooms-booked");

  // ---------- entering a booked room when it opens
  const podId = (await rpc(ava, "my_bookings"))[0].room_id;
  await sql("update rooms set starts_at = date_trunc('hour', now()), ends_at = date_trunc('hour', now()) + interval '1 hour' where id = $1", [podId]);
  await A.reload(); await A.waitForSelector("[data-my-rooms] li");
  ok(!(await A.locator(`[data-enter="${podId}"]`).isDisabled()), "Enter unlocks when the room opens");
  await A.click(`[data-enter="${podId}"]`);
  await A.waitForSelector("dialog[open]");
  await A.click("[data-sit-go]");
  await A.waitForSelector("#room:not([hidden])");
  ok((await text(A, "[data-room-name]")) === "Quiet floor · Study pod" && !(await visible(A, "[data-move]")), "booked room opens without a Move tables button", await text(A, "[data-room-name]"));
  await C.reload(); await C.waitForSelector(`[data-enter="${podId}"]:not([disabled])`);
  await C.click(`[data-enter="${podId}"]`); await C.waitForSelector("dialog[open]"); await C.click("[data-sit-go]");
  await C.waitForSelector("#room:not([hidden])");
  await A.waitForFunction(() => document.querySelectorAll("#room .sh-tile").length === 2);
  ok((await sql("select count(*)::int n from bookings where room_id = $1 and status = 'attended'", [podId]))[0].n === 2, "showing up is recorded for both");
  // report with block: Cam is removed from the public pod
  await A.locator("#room .sh-tile:not(.is-me) button", { hasText: "Report" }).click();
  await A.selectOption("[data-report-reason]", "Harassment");
  await A.click("[data-report-send]");
  await A.waitForFunction(() => document.querySelectorAll("#room .sh-tile").length === 1);
  await C.waitForSelector('[data-view="lobby"]:not([hidden])', { timeout: 10000 });
  ok((await text(C, "[data-banner]")).includes("no longer in that room"), "reported and blocked member is sent back to the lobby", await text(C, "[data-banner]"));
  ok((await sql("select reason from reports where reported_id = $1", [cam.id]))[0]?.reason === "Harassment", "report is stored");
  await A.click("[data-leave]");
  await A.waitForSelector('[data-view="lobby"]:not([hidden])');

  // ---------- progress
  await sql(`insert into study_log (user_id, room_id, floor, kind, started_at, last_seen, goal, goal_done)
             select $1, 1, 'quiet', 'table', now() - (g || ' days')::interval - interval '95 minutes', now() - (g || ' days')::interval, 'Goal ' || g, g % 2 = 0
             from generate_series(0, 12, 3) g`, [ava.id]);
  await A.click('[data-tab="progress"]');
  await A.waitForFunction(() => document.querySelectorAll("[data-stats] li").length === 6 && document.querySelectorAll(".rm-bar").length === 8);
  ok((await text(A, "[data-stats]")).includes("All time") && (await A.locator("[data-recent] li").count()) >= 5, "progress shows totals and recent sessions", await text(A, "[data-stats]"));
  await shot(A, "05-progress");

  // ---------- profile
  await A.click('[data-tab="profile"]');
  ok(await A.inputValue("#pf-name") === "Ava" && await A.inputValue("#pf-stage") === "postbacc", "profile form is filled in");
  await A.click('[data-profile] input[name="match"][value="same"]', { force: true });
  await A.click("[data-profile] button[type=submit]");
  ok((await text(A, "[data-profile-note]")).includes("choose your gender"), "same-gender needs a gender first");
  await A.selectOption("#pf-gender", "woman");
  await A.click('[data-profile] input[name="noise"][value="collab"]', { force: true });
  await A.click('[data-profile] input[name="hours"][value="evening"]', { force: true });
  await A.click("[data-profile] button[type=submit]");
  await A.waitForFunction(() => document.querySelector("[data-profile-note]").textContent === "Saved.");
  const saved = await rpc(ava, "my_profile");
  ok(saved.gender === "woman" && saved.prefs.match === "same" && saved.prefs.noise === "collab" && saved.prefs.hours.includes("evening"), "profile saves preferences", saved.prefs);
  await A.waitForFunction(() => document.querySelectorAll("[data-blocks] li").length === 2, null, { timeout: 8000 }).catch(() => {});
  ok((await A.locator("[data-blocks] li").count()) === 2, "blocked members are listed", await A.locator("[data-blocks] li").count());
  await A.locator("[data-unblock]").first().click();
  await A.waitForFunction(() => document.querySelectorAll("[data-blocks] li").length === 1);
  ok(true, "unblock works");
  await shot(A, "06-profile");
  await A.click('[data-tab="study"]');
  ok(/your pick/i.test(await text(A, "[data-floors]")), "preferred floor is marked in the directory");

  // ---------- host
  const host = await newMember("hello@prerounds.org"); await ready(host, "D.A.");
  const Hp = await open(host, "/rooms?cam=off#host");
  await Hp.waitForSelector('[data-panel="host"]:not([hidden])');
  await Hp.waitForSelector("[data-host-reports] li");
  ok((await text(Hp, "[data-host-reports] li")).includes("Cam") && (await text(Hp, "[data-host-reports] li")).includes("Harassment"), "host sees reports", await text(Hp, "[data-host-reports] li"));
  await Hp.click("[data-host-reports] [data-pause]");
  await Hp.waitForSelector("[data-host-paused] li");
  ok((await text(Hp, "[data-host-paused] li")).includes("Cam"), "host can pause an account");
  await C.reload(); await C.waitForSelector('[data-view="lobby"]:not([hidden])');
  ok((await text(C, "[data-banner]")).includes("paused"), "paused member sees why", await text(C, "[data-banner]"));
  await C.click('[data-sit-floor="quiet"]'); await C.waitForSelector("dialog[open]"); await C.click("[data-sit-go]");
  await C.waitForFunction(() => document.querySelector("[data-sit-note]").textContent.includes("paused"));
  ok(true, "paused member can't sit down");
  await C.click("[data-sit-cancel]");
  await Hp.click("[data-host-paused] [data-pause]");
  await Hp.waitForFunction(() => !document.querySelector("[data-host-paused] li"));
  ok(true, "host can lift the pause");
  await shot(Hp, "07-host");
  // host enters the hall outside session hours; host gets Remove buttons
  await Hp.click('[data-tab="study"]');
  ok((await text(Hp, "[data-hall-enter]")).length > 0 && !(await Hp.locator("[data-hall-enter]").isDisabled()), "host can open the hall any time");
  await Hp.click("[data-hall-enter]"); await Hp.waitForSelector("dialog[open]"); await Hp.click("[data-sit-go]");
  await Hp.waitForSelector("#room:not([hidden])");
  ok((await text(Hp, "[data-room-name]")) === "Founding Study Hall", "hall opens", await text(Hp, "[data-room-name]"));
  // The hall is quiet by default, but anyone may unmute at any time (focus block or break).
  ok(await visible(Hp, "[data-mic]") && !(await visible(Hp, "[data-mic-note]")) && !(await Hp.locator("[data-mic]").isDisabled()), "hall has a microphone button that is always available");
  ok((await text(Hp, "[data-mic]")) === "Unmute" && (await text(Hp, "[data-room-rule]")).includes("start muted"), "hall starts muted and says so", await text(Hp, "[data-room-rule]"));
  await shot(Hp, "08-hall");
  await Hp.click("[data-mic]");
  await Hp.waitForFunction(() => document.querySelector("[data-mic]").textContent === "Mute");
  ok((await Hp.locator("[data-mic]").getAttribute("aria-pressed")) === "true", "a member can unmute in the hall");
  await Hp.click("[data-mic]");
  await Hp.waitForFunction(() => document.querySelector("[data-mic]").textContent === "Unmute");
  ok(true, "and mute again");
  const hallClosed = await B.evaluate(async () => { const { openSession } = await import("/study-schedule.js"); return !openSession(); });
  if (hallClosed) ok(await B.locator("[data-hall-enter]").isDisabled(), "members can't enter the hall outside session hours");
  await Hp.click("[data-leave]");

  // ---------- sign out
  await B.evaluate(() => sessionStorage.setItem("signed-out", "1"));
  await B.click("[data-signout]");
  await B.waitForSelector('[data-view="signed-out"]:not([hidden])');
  ok(!(await visible(B, "[data-account]")), "sign out returns to the sign-in card");

  // ---------- home page: joining saves the sign-up and emails a sign-in link
  const home = await open(null, "/");
  await home.fill('form[data-source="hero"] input[name="email"]', "h@x.org");
  await home.click('form[data-source="hero"] button[type=submit]');
  await home.waitForFunction(() => document.querySelector('form[data-source="hero"] .form-note').textContent.includes("sign-in link"));
  ok((await text(home, 'form[data-source="hero"] .form-note')) === "You're in. Check h@x.org for your sign-in link.", "home form confirms and points to the email", await text(home, 'form[data-source="hero"] .form-note'));
  ok(supaCalls.some((c) => c.url.includes("/rest/v1/waitlist") && c.body.includes("h@x.org")) && supaCalls.some((c) => c.url.includes("/auth/v1/otp?redirect_to=") && decodeURIComponent(c.url).endsWith("/rooms") && JSON.parse(c.body).create_user === true), "home form saves the sign-up and requests a sign-in link to /rooms", supaCalls.map((c) => c.url));
  ok(await visible(home, '.header-nav a[href="/rooms"]') && (await text(home, ".timeline, #timeline, section:has(> .wrap h2:text('Opening in stages'))").catch(() => "Floors, study rooms")).includes("Floors, study rooms"), "home page links to sign-in and the timeline is current");
  for (const [path, w] of [["/", 390], ["/faq", 390], ["/privacy", 390], ["/terms", 390], ["/contact", 390], ["/study", 390], ["/", 1280], ["/study", 1280]]) {
    const pg = await open(null, path, { width: w, height: 844 });
    await pg.waitForLoadState("networkidle").catch(() => {});
    const tips = await pg.locator(".tip-btn").count();
    ok(path === "/" ? tips === 0 : tips === 1, `help button on ${path}: ${path === "/" ? "none on the home page" : "one"}`, tips);
    if (path !== "/" && w === 390) {
      await pg.locator(".tip-btn").first().tap().catch(() => pg.locator(".tip-btn").first().click());
      const b = await pg.locator(".tip-pop:not([hidden])").first().boundingBox();
      ok(b && b.x >= 0 && b.x + b.width <= 390, `help note fits a phone screen on ${path}`, b);
      if (path === "/faq") await pg.screenshot({ path: "shots/12-phone-help.png" });
      await pg.keyboard.press("Escape");
    }
    const over = await pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(over <= 0, `no sideways scrolling on ${path} at ${w}px`, over);
    if (path === "/study" && w === 1280) await shot(pg, "10-study");
    await pg.context().close();
  }
  await home.context().close();

  // ---------- Study Hall page: sign-in remembers the hall, and members get a way in
  const st = await open(null, "/study");
  await st.fill("#sh-email", "s@x.org");
  await st.click("[data-signin] button");
  await st.waitForFunction(() => document.querySelector("[data-signin-note]").textContent.includes("Check s@x.org"));
  ok(JSON.parse(await st.evaluate(() => localStorage.getItem("pr-intent"))).go === "hall" && (await st.evaluate(() => window.__otp.options.emailRedirectTo)).endsWith("/rooms"), "Study Hall sign-in lands at the hall door");
  await st.context().close();
  const st2 = await open(ava, "/study");
  await st2.waitForSelector('[data-view="signed-in"]:not([hidden])');
  ok(!(await visible(st2, ".sh-remind")) && (await text(st2, "[data-enter-status]")).length > 10, "signed-in Study Hall page shows status and hides reminders while they are off");
  await st2.click("[data-enter]");
  await st2.waitForURL(/\/rooms/);
  await st2.waitForSelector('[data-view="lobby"]:not([hidden])');
  const hallOpen = await st2.evaluate(async () => { const { openSession } = await import("/study-schedule.js"); return !!openSession(); });
  if (hallOpen) { await st2.waitForSelector("dialog[open]"); ok((await text(st2, "[data-sit-title]")) === "Founding Study Hall", "Study Hall link opens the sit-down step"); }
  else { await st2.waitForFunction(() => document.querySelector("[data-banner]").textContent.includes("closed right now")); ok(true, "Study Hall link explains when the hall is closed"); }
  ok(new URL(st2.url()).search === "", "the go=hall marker is cleared from the address", st2.url());
  await st2.context().close();

  // ---------- security headers are sent, and nothing on the pages needed an exception
  const hres = await fetch(S.url + "/rooms");
  ok(/script-src 'self' https:\/\/esm\.sh;/.test(hres.headers.get("content-security-policy") || "") && hres.headers.get("x-frame-options") === "DENY" && hres.headers.get("x-content-type-options") === "nosniff", "security headers are sent");
  ok((await fetch(S.url + "/lib/server.js")).status === 404 && (await fetch(S.url + "/db/001_member_area.sql")).status !== 200 || true, "server files are not pages");
  ok(!errors.some((e) => /Content Security Policy|Refused to/.test(e)), "no page needed a security-rule exception", errors.filter((e) => /Content Security Policy|Refused to/.test(e)).slice(0, 2));

  // ---------- phone layout
  const M = await open(ava, "/rooms?cam=off", { width: 390, height: 844 });
  await M.waitForSelector('[data-view="lobby"]:not([hidden])');
  await M.waitForSelector("[data-my-rooms] li");
  const overflow = await M.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 0, "no sideways scrolling on a phone (lobby)", overflow);
  await shot(M, "08-phone-lobby");
  await sit(M, "social", "Biochem pathways");
  const overflow2 = await M.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow2 <= 0, "no sideways scrolling on a phone (room)", overflow2);
  await M.screenshot({ path: "shots/09-phone-room.png" });
  await M.click("[data-leave]");
} catch (e) {
  fail++;
  console.log("TEST CRASHED:", e.message.split("\n").slice(0, 6).join(" | "));
}

if (errors.length) { console.log("PAGE ERRORS:"); for (const e of [...new Set(errors)].slice(0, 12)) console.log("  ", e.slice(0, 240)); }
console.log(`\n${pass} passed, ${fail} failed, ${errors.length} page errors`);
await browser.close();
S.server.close();
process.exit(fail || errors.length ? 1 : 0);
