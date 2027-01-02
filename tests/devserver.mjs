// Local test server: the real site files and the real api/room.js, wired to a local database and a pretend video service.
import { register } from "node:module";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
register("./loader.mjs", import.meta.url);

const SITE = "/home/claude/website";
const SUPA = "https://chhkoajmaxjweugakhzm.supabase.co";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ics": "text/calendar", ".xml": "application/xml", ".txt": "text/plain" };

export async function start(port = 4173) {
  const H = await import("./harness.mjs");
  const { state: stream } = await import("./fake-stream-node.mjs");
  const db = await H.makeDb();
  process.env.STREAM_API_KEY = "testkey"; process.env.STREAM_API_SECRET = "testsecret";

  let chain = Promise.resolve();
  const locked = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  const who = (auth) => {
    const m = /^Bearer test\.(.+)$/.exec(auth || "");
    if (!m) return null;
    try { return JSON.parse(Buffer.from(m[1], "base64url").toString()); } catch { return null; }
  };
  const tokenFor = (member) => "test." + Buffer.from(JSON.stringify(member)).toString("base64url");
  async function runRpc(auth, fn, args) {
    const member = who(auth);
    try { return { status: 200, body: await locked(() => H.rpc(db, member, fn, args || {})) }; }
    catch (e) {
      const denied = /permission denied/.test(e.message);
      return { status: denied ? 401 : 400, body: { code: denied ? "42501" : "P0001", message: e.message } };
    }
  }

  // api/room.js talks to Supabase with fetch: answer those calls from the local database.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(`${SUPA}/rest/v1/rpc/`)) {
      const out = await runRpc(init.headers?.Authorization, u.split("/rpc/")[1], JSON.parse(init.body || "{}"));
      return new Response(JSON.stringify(out.body), { status: out.status, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(url, init);
  };
  const room = (await import(`${SITE}/api/room.js`)).default;

  // Send the same security headers the live site will send (from vercel.json).
  const siteHeaders = Object.fromEntries((JSON.parse(await readFile(join(SITE, "vercel.json"), "utf8")).headers?.[0]?.headers || []).map((h) => [h.key, h.value]));
  const server = http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(siteHeaders)) res.setHeader(k, v);
    const url = new URL(req.url, `http://localhost:${port}`);
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const json = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    try {
      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        const out = await runRpc(req.headers.authorization, url.pathname.split("/rpc/")[1], raw ? JSON.parse(raw) : {});
        return json(out.status, out.body);
      }
      if (url.pathname === "/api/room") {
        const fake = { method: req.method, headers: req.headers, body: raw ? JSON.parse(raw) : {} };
        const out = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { json(this.code || 200, b); } };
        return await room(fake, out);
      }
      if (url.pathname === "/api/reminders") return json(503, { error: "off" });
      if (url.pathname === "/__stream/join") {
        const b = JSON.parse(raw); const t = JSON.parse(Buffer.from(b.token.replace(/^fake\./, ""), "base64url").toString());
        const c = stream.calls.get(b.cid);
        if (!c || !t.call_cids.includes(b.cid)) return json(403, { error: "This pass doesn't open that room." });
        if (c.blocked.has(t.user_id)) return json(403, { error: "blocked" });
        if (c.participants.size >= c.max) return json(403, { error: "participants limit reached" });
        c.participants.set(b.sessionId, { sessionId: b.sessionId, userId: t.user_id, name: stream.users.get(t.user_id)?.name, video: false, audio: false });
        return json(200, {});
      }
      if (url.pathname === "/__stream/publish") {
        const b = JSON.parse(raw); const p = stream.calls.get(b.cid)?.participants.get(b.sessionId);
        if (p) {
          const type = b.cid.split(":")[0];
          const grants = stream.types[type]?.grants?.call_member || [];
          p.video = b.video && grants.includes("send-video"); p.audio = b.audio && grants.includes("send-audio");
        }
        return json(200, {});
      }
      if (url.pathname === "/__stream/leave") { const b = JSON.parse(raw); stream.calls.get(b.cid)?.participants.delete(b.sessionId); return json(200, {}); }
      if (url.pathname === "/__stream/state") {
        const c = stream.calls.get(url.searchParams.get("cid")); const sid = url.searchParams.get("sessionId");
        if (!c) return json(200, { participants: [], events: [], removed: true });
        const events = c.events.filter((e) => e.sessionId === sid); c.events = c.events.filter((e) => e.sessionId !== sid);
        return json(200, { participants: [...c.participants.values()], events, removed: !c.participants.has(sid) });
      }
      let path = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
      if (path === "/" ) path = "/index.html";
      if (!extname(path)) path += ".html";
      const data = await readFile(join(SITE, path));
      res.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(data);
    } catch (e) {
      if (e.code === "ENOENT") { res.writeHead(404); return res.end("not found"); }
      console.error("server error", url.pathname, e.message);
      json(500, { error: e.message });
    }
  });
  await new Promise((r) => server.listen(port, r));
  return { db, H, stream, server, tokenFor, locked, url: `http://localhost:${port}` };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const s = await start(Number(process.argv[2]) || 4173);
  console.log("listening", s.url);
}
