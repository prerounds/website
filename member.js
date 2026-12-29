// Shared by the member pages: sign-in, the database connection, and small helpers.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.117.3";

export const SUPABASE_URL = "https://chhkoajmaxjweugakhzm.supabase.co";
export const SUPABASE_KEY = "sb_publishable_Oj-bEfguqOrt-5N-9pILLw_jhTFdI2r"; // public key

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, detectSessionInUrl: true, flowType: "implicit" },
});

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

export const STAGES = {
  undergrad: "Undergraduate", postbacc: "Post-bacc", grad: "Master's or graduate program",
  gap_year: "Gap year", applying: "Applying to medical school", other: "Other",
};
export const STAGE_SHORT = { undergrad: "Undergrad", postbacc: "Post-bacc", grad: "Graduate", gap_year: "Gap year", applying: "Applying", other: "" };
export const KINDS = { partner: "1-on-1", pod: "Pod of 2–4", group: "Group of 5–6", table: "Drop-in table", hall: "Study Hall" };

// Call a database function as the signed-in member. Throws an Error with a message a person can read.
export async function rpc(fn, args = {}) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const known = error.code === "P0001" && error.message;
    const missing = error.code === "PGRST202" || /could not find the function/i.test(error.message || "");
    throw new Error(known || (missing ? "The study rooms aren't set up yet." : "Something went wrong. Please try again."));
  }
  return data;
}

// Call the server function that seats members and handles block, report and remove.
export async function api(action, body = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Please sign in first.");
  let res;
  try {
    res = await fetch("/api/room", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ...body }),
    });
  } catch {
    throw new Error("Couldn't reach the server. Check your connection and try again.");
  }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || "Something went wrong. Please try again.");
  return out;
}

export async function sendSignInLink(email, path) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, message: "Enter a valid email address." };
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: `${location.origin}${path}`, shouldCreateUser: true },
  });
  if (error) {
    return {
      ok: false,
      message: /rate|limit/i.test(error.message)
        ? "Too many sign-in emails just now. Please try again in a few minutes."
        : "We couldn't send the link. Please try again, or email hello@prerounds.org.",
    };
  }
  return { ok: true, message: `Check ${email} for your sign-in link. It may take a minute, and check spam just in case.` };
}

// ---------- time helpers
export const fmtClock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export function fmtMinutes(mins) {
  const m = Math.max(0, Math.round(mins || 0));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
export function fmtDay(date, now = new Date()) {
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(date) - day(now)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}
export const fmtTime = (date) => date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export const fmtWhen = (iso) => { const d = new Date(iso); return `${fmtDay(d)}, ${fmtTime(d)}`; };

let toastTimer = null;
export function toast(text) {
  const el = $("[data-toast]");
  if (!el) return;
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 5000);
}
