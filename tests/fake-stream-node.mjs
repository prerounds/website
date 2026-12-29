// A pretend video service for local tests. Mirrors the few calls api/room.js makes.
export const state = (globalThis.__fakeStream ??= { users: new Map(), calls: new Map(), types: {}, log: [] });

function removeFrom(call, userId, type) {
  for (const [sid, p] of call.participants) {
    if (p.userId === userId) { call.participants.delete(sid); call.events.push({ type, user: { id: userId }, sessionId: sid }); }
  }
}

export class StreamClient {
  constructor(key, secret) { this.key = key; this.secret = secret; }
  async upsertUsers(users) { for (const u of users) state.users.set(u.id, u); }
  generateCallToken(payload) { return "fake." + Buffer.from(JSON.stringify(payload)).toString("base64url"); }
  video = {
    listCallTypes: async () => ({ call_types: state.types }),
    createCallType: async (b) => { state.types[b.name] = b; state.log.push(["createCallType", b.name]); },
    updateCallType: async (b) => { state.types[b.name] = b; },
    call: (type, id) => {
      const cid = `${type}:${id}`;
      return {
        getOrCreate: async (req) => {
          if (!state.types[type]) throw new Error("call type does not exist");
          let c = state.calls.get(cid);
          if (!c) {
            c = { cid, blocked: new Set(), participants: new Map(), events: [], max: req?.data?.settings_override?.limits?.max_participants ?? 99 };
            state.calls.set(cid, c);
          }
          return { call: { blocked_user_ids: [...c.blocked] } };
        },
        unblockUser: async ({ user_id }) => { state.calls.get(cid)?.blocked.delete(user_id); state.log.push(["unblock", cid, user_id]); },
        blockUser: async ({ user_id }) => {
          const c = state.calls.get(cid); if (!c) throw new Error("no such call");
          c.blocked.add(user_id); removeFrom(c, user_id, "call.blocked_user"); state.log.push(["block", cid, user_id]);
        },
        kickUser: async ({ user_id }) => {
          const c = state.calls.get(cid); if (!c) throw new Error("no such call");
          removeFrom(c, user_id, "call.kicked_user"); state.log.push(["kick", cid, user_id]);
        },
      };
    },
  };
}
