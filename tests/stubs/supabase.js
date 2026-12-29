// Test stand-in for supabase-js: the "session" comes from localStorage, RPCs go to the local test server.
export function createClient() {
  const listeners = new Set();
  const read = () => { try { return JSON.parse(localStorage.getItem("test-session")); } catch { return null; } };
  return {
    auth: {
      async getSession() { return { data: { session: read() } }; },
      onAuthStateChange(fn) { listeners.add(fn); return { data: { subscription: { unsubscribe() { listeners.delete(fn); } } } }; },
      async signInWithOtp({ email, options }) { window.__otp = { email, options }; return { error: null }; },
      async signOut() { localStorage.removeItem("test-session"); listeners.forEach((f) => f("SIGNED_OUT", null)); return { error: null }; },
      async updateUser() { return { data: {}, error: null }; },
    },
    async rpc(fn, args) {
      const s = read();
      const r = await fetch(`/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(s ? { Authorization: `Bearer ${s.access_token}` } : {}) },
        body: JSON.stringify(args || {}),
      });
      const t = await r.text();
      const d = t ? JSON.parse(t) : null;
      return r.ok ? { data: d, error: null } : { data: null, error: d };
    },
    from() { return { insert: async () => ({ error: null }) }; },
  };
}
