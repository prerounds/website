// A local stand-in for the PreRounds Supabase database, used only for testing.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

export const SCHEMA = "/home/claude/website/db/001_member_area.sql";

export async function makeDb() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
    grant usage on schema auth to anon, authenticated;
    grant usage on schema public to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create table public.waitlist (id bigint generated always as identity primary key, created_at timestamptz default now(),
      first_name text, email text unique, stage text, source text, preferences jsonb);
    alter table public.waitlist enable row level security;
    create table public.reports (id uuid primary key default gen_random_uuid(), created_at timestamptz default now(),
      reporter uuid default auth.uid(), reporter_email text default (auth.jwt() ->> 'email'), reported_user text,
      reported_name text, reason text, room text default 'study-hall');
    alter table public.reports enable row level security;
  `);
  await db.exec(readFileSync(SCHEMA, "utf8"));
  // Later updates, in the order they are run on the real database.
  for (const extra of ["002_host_removal_pause.sql", "003_hardening.sql", "004_hall_open_mic.sql"]) {
    await db.exec(readFileSync(SCHEMA.replace("001_member_area.sql", extra), "utf8"));
  }
  return db;
}

// Create a signed-in member (like a verified email sign-in) and return a handle.
export async function member(db, email) {
  const { rows } = await db.query("insert into auth.users (email) values ($1) returning id", [email]);
  return { id: rows[0].id, email };
}

// Call an RPC the way the browser would: as role "authenticated" (or "anon") with that member's sign-in.
export async function rpc(db, who, fn, args = {}) {
  const claims = who ? JSON.stringify({ sub: who.id, email: who.email, role: "authenticated" }) : "";
  const keys = Object.keys(args);
  const call = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims]);
  await db.exec(`set role ${who ? "authenticated" : "anon"}`);
  try {
    const { rows } = await db.query(call, keys.map((k) => args[k]));
    return rows[0].r;
  } finally {
    await db.exec("reset role");
  }
}

export async function rpcErr(db, who, fn, args = {}) {
  try { await rpc(db, who, fn, args); return null; } catch (e) { return e.message; }
}
