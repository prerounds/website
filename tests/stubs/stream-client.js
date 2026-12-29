// Test stand-in for the Stream video client. Participants come from the local test server.
const subject = (v) => {
  const subs = new Set();
  return { get value() { return v; }, next(n) { v = n; subs.forEach((f) => f(v)); }, subscribe(f) { subs.add(f); f(v); return { unsubscribe() { subs.delete(f); } }; } };
};
const post = (path, body) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

class Call {
  constructor(client, cid) {
    this.client = client; this.cid = cid; this.sessionId = Math.random().toString(36).slice(2);
    const p = (this._p = subject([])), cs = (this._cs = subject("idle"));
    this._handlers = {};
    const device = (key) => {
      const s = subject("disabled");
      const set = async (v) => { s.next(v); await this._publish(); };
      return { state: { status$: s, get status() { return s.value; } }, enable: () => set("enabled"), disable: () => set("disabled"), toggle: () => set(s.value === "enabled" ? "disabled" : "enabled") };
    };
    this.camera = device("video"); this.microphone = device("audio");
    this.state = { participants$: p, callingState$: cs, get participants() { return p.value; }, get callingState() { return cs.value; } };
  }
  async _publish() {
    if (this._cs.value !== "joined") return;
    await post("/__stream/publish", { cid: this.cid, sessionId: this.sessionId, video: this.camera.state.status === "enabled", audio: this.microphone.state.status === "enabled" });
  }
  async join() {
    const r = await post("/__stream/join", { cid: this.cid, token: this.client.token, sessionId: this.sessionId });
    if (!r.ok) throw new Error((await r.json()).error);
    this._cs.next("joined");
    await this._sync();
    this._poll = setInterval(() => this._sync(), 300);
  }
  async _sync() {
    const r = await fetch(`/__stream/state?cid=${encodeURIComponent(this.cid)}&sessionId=${this.sessionId}`);
    const out = await r.json();
    this._p.next(out.participants.map((x) => ({ ...x, isLocalParticipant: x.sessionId === this.sessionId, publishedTracks: [x.video ? 2 : null, x.audio ? 1 : null].filter(Boolean), isSpeaking: false })));
    for (const e of out.events) (this._handlers[e.type] || []).forEach((h) => h(e));
    if (out.removed && this._cs.value === "joined") { clearInterval(this._poll); this._cs.next("left"); }
  }
  async leave() { clearInterval(this._poll); if (this._cs.value === "joined") await post("/__stream/leave", { cid: this.cid, sessionId: this.sessionId }); this._cs.next("left"); }
  setViewport() { return () => {}; }
  // Like the real library: connecting a video element announces a participant update straight away.
  bindVideoElement() { this._p.next(this._p.value.map((x) => ({ ...x }))); return () => {}; }
  bindAudioElement() { return () => {}; }
  on(type, fn) { (this._handlers[type] ||= []).push(fn); return () => { this._handlers[type] = this._handlers[type].filter((h) => h !== fn); }; }
}
export class StreamVideoClient {
  constructor({ user, token }) { this.user = user; this.token = token; }
  call(type, id) { return new Call(this, `${type}:${id}`); }
  async disconnectUser() {}
}
