-- PreRounds member area: profiles, floors and tables, study rooms, tracking, safety.
-- Run in the Supabase SQL editor. Safe to run again (it only creates or replaces).
-- The tables are closed to the browser (row security on, no policies). Members reach
-- them only through the functions at the bottom, which always act as the signed-in member.

-- ---------------------------------------------------------------- tables
create table if not exists public.settings (key text primary key, value jsonb not null);
insert into public.settings (key, value) values
  ('host_emails', '["hello@prerounds.org"]'::jsonb),
  ('founding_open', 'true'::jsonb)
on conflict (key) do nothing;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  stage text,
  prefs jsonb not null default '{}'::jsonb,
  gender text,
  tz text,
  founding boolean not null default true,
  role text not null default 'member',
  agreed_at timestamptz,
  suspended_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.rooms (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('table','hall','partner','pod','group')),
  floor text not null check (floor in ('quiet','collab','social')),
  n int,
  only_gender text,
  capacity int not null,
  starts_at timestamptz,
  ends_at timestamptz,
  private boolean not null default false,
  code text unique,
  title text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists rooms_match_idx on public.rooms (starts_at, kind, floor) where starts_at is not null;

create table if not exists public.presence (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  room_id bigint not null references public.rooms(id) on delete cascade,
  goal text,
  goal_done boolean not null default false,
  joined_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
create index if not exists presence_room_idx on public.presence (room_id);

create table if not exists public.study_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  room_id bigint,
  floor text,
  kind text,
  started_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  goal text,
  goal_done boolean not null default false
);
create index if not exists study_log_user_idx on public.study_log (user_id, started_at desc);

create table if not exists public.bookings (
  room_id bigint not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'booked' check (status in ('booked','attended','cancelled','removed')),
  created_at timestamptz not null default now(),
  primary key (room_id, user_id)
);
create index if not exists bookings_user_idx on public.bookings (user_id);

create table if not exists public.blocks (
  blocker uuid not null references public.profiles(id) on delete cascade,
  blocked uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked)
);

alter table public.reports add column if not exists reported_id uuid;
alter table public.reports add column if not exists room_id bigint;

alter table public.settings enable row level security;
alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.presence enable row level security;
alter table public.study_log enable row level security;
alter table public.bookings enable row level security;
alter table public.blocks enable row level security;

-- ---------------------------------------------------------------- helpers (not callable from the browser)
create or replace function public.pr_clean(t text, n int) returns text
language sql immutable as $$
  select nullif(left(btrim(regexp_replace(coalesce(t, ''), '[[:cntrl:]<>]', '', 'g')), n), '')
$$;

create or replace function public.pr_uid() returns uuid
language plpgsql stable as $$
declare u uuid := auth.uid();
begin
  if u is null then raise exception 'Please sign in first.'; end if;
  return u;
end $$;

create or replace function public.pr_room_json(r public.rooms) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'room_id', r.id, 'kind', r.kind, 'floor', r.floor, 'capacity', r.capacity,
    'label', case r.kind when 'table' then 'Table ' || r.n when 'hall' then 'Founding Study Hall'
               else coalesce(r.title, case r.kind when 'partner' then '1-on-1 room' when 'pod' then 'Study pod' else 'Group room' end) end,
    'cid', (case when r.floor = 'quiet' then 'pr_quiet' else 'pr_talk' end) || ':' || r.floor || '-'
           || (case r.kind when 'table' then 't' when 'hall' then 'h' else 'r' end) || r.id,
    'starts_at', r.starts_at, 'ends_at', r.ends_at, 'only_gender', r.only_gender, 'private', r.private)
$$;

create or replace function public.pr_code() returns text
language plpgsql volatile set search_path = public, pg_temp as $$
declare c text; a text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
begin
  loop
    select string_agg(substr(a, 1 + floor(random() * length(a))::int, 1), '') into c from generate_series(1, 7);
    exit when not exists (select 1 from rooms where code = c);
  end loop;
  return c;
end $$;

-- The member's profile, after checking they may sit down.
create or replace function public.pr_ready(u uuid) returns public.profiles
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p profiles;
begin
  select * into p from profiles where id = u;
  if not found then raise exception 'Set up your profile first.'; end if;
  if p.suspended_until is not null and p.suspended_until > now() then
    raise exception 'Your account is paused for now. Email hello@prerounds.org if you think this is a mistake.';
  end if;
  if p.display_name is null then raise exception 'Add the name others will see first.'; end if;
  if p.agreed_at is null then raise exception 'Please confirm you''re 18 or older and agree to the community rules.'; end if;
  return p;
end $$;

create or replace function public.pr_blocked(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from blocks x where (x.blocker = a and x.blocked = b) or (x.blocker = b and x.blocked = a))
$$;

create or replace function public.pr_seat(u uuid, r public.rooms) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into presence (user_id, room_id) values (u, r.id)
  on conflict (user_id) do update set room_id = excluded.room_id, joined_at = now(), last_seen = now();
  insert into study_log (user_id, room_id, floor, kind, goal, goal_done)
  select u, r.id, r.floor, r.kind, s.goal, s.goal_done from presence s where s.user_id = u;
end $$;

create or replace function public.pr_reliability(u uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('attended', a, 'missed', m, 'score', case when a + m >= 3 then round(100.0 * a / (a + m)) end)
  from (
    select count(*) filter (where b.status = 'attended') as a, count(*) filter (where b.status = 'booked') as m
    from bookings b join rooms r on r.id = b.room_id
    where b.user_id = u and r.ends_at < now()
  ) s
$$;

-- Who is at the table, as seen by member u.
create or replace function public.pr_room_state(u uuid, r public.rooms) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'room', pr_room_json(r),
    'mates', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.user_id, 'name', q.display_name, 'goal', s.goal, 'done', s.goal_done,
        'founding', q.founding, 'stage', q.stage, 'host', q.role = 'host',
        'lead', r.private and r.created_by = s.user_id) order by s.joined_at), '[]'::jsonb)
      from presence s join profiles q on q.id = s.user_id
      where s.room_id = r.id and s.last_seen > now() - interval '150 seconds' and not pr_blocked(u, s.user_id)),
    'hidden', (
      select coalesce(jsonb_agg(s.user_id), '[]'::jsonb)
      from presence s where s.room_id = r.id and pr_blocked(u, s.user_id)),
    'can_remove', (r.private and r.created_by = u) or exists (select 1 from profiles where id = u and role = 'host'))
$$;

-- Removes a member from the room they are in and says which video room to drop them from.
create or replace function public.pr_unseat(target uuid, only_room bigint, mark_removed boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r rooms;
begin
  select t.* into r from presence s join rooms t on t.id = s.room_id
   where s.user_id = target and (only_room is null or s.room_id = only_room);
  if not found then
    if mark_removed and only_room is not null then
      update bookings set status = 'removed' where room_id = only_room and user_id = target and status in ('booked','attended');
    end if;
    return null;
  end if;
  delete from presence where user_id = target;
  if mark_removed and r.kind in ('partner','pod','group') then
    update bookings set status = 'removed' where room_id = r.id and user_id = target;
  end if;
  return jsonb_build_object('cid', pr_room_json(r)->>'cid', 'user', 'm_' || target::text);
end $$;

-- ---------------------------------------------------------------- profile
create or replace function public.my_profile() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u uuid := pr_uid();
  em text := lower(coalesce(auth.jwt() ->> 'email', ''));
  p profiles;
  w record;
  has_w boolean := false;
  pf jsonb := '{}'::jsonb;
begin
  select * into p from profiles where id = u;
  if not found then
    select first_name, stage, preferences into w from waitlist
     where lower(email) = em and em <> '' order by (preferences is not null) desc, created_at desc limit 1;
    has_w := found;
    if has_w and w.preferences is not null and jsonb_typeof(w.preferences) = 'object' then
      pf := jsonb_strip_nulls(jsonb_build_object(
        'noise', case w.preferences->>'noise' when 'Quiet floor' then 'quiet' when 'Collaborative floor' then 'collab' when 'Social floor' then 'social' end,
        'format', case w.preferences->>'format' when '1-on-1 partner' then 'partner' when 'Pod of 2–4' then 'pod' when 'Group of 5–6' then 'group' when 'Drop-in tables' then 'table' end,
        'hours', (select jsonb_agg(k) from (
            select case h when 'Early morning' then 'early' when 'Daytime' then 'day' when 'Evening' then 'evening' when 'Late night' then 'late' end as k
            from jsonb_array_elements_text(case when jsonb_typeof(w.preferences->'hours') = 'array' then w.preferences->'hours' else '[]'::jsonb end) h) z where k is not null),
        'match', case w.preferences->>'match' when 'Same gender only' then 'same' when 'Anyone' then 'anyone' end));
    end if;
    insert into profiles (id, display_name, stage, prefs, founding)
    values (u,
            case when has_w then pr_clean(w.first_name, 40) end,
            case when has_w and w.stage in ('undergrad','postbacc','grad','gap_year','applying') then w.stage end,
            pf,
            coalesce((select value = 'true'::jsonb from settings where key = 'founding_open'), true))
    on conflict (id) do nothing;
    select * into p from profiles where id = u;
  end if;
  if p.role <> 'host' and em <> '' and coalesce((select value ? em from settings where key = 'host_emails'), false) then
    update profiles set role = 'host' where id = u;
    p.role := 'host';
  end if;
  return jsonb_build_object(
    'id', p.id, 'email', em, 'name', p.display_name, 'stage', p.stage, 'prefs', p.prefs, 'gender', p.gender,
    'tz', p.tz, 'founding', p.founding, 'host', p.role = 'host', 'agreed', p.agreed_at is not null,
    'suspended_until', case when p.suspended_until > now() then p.suspended_until end,
    'member_since', p.created_at);
end $$;

create or replace function public.save_profile(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u uuid := pr_uid();
  st text := p->>'stage';
  g text := p->>'gender';
  hrs jsonb;
  pf jsonb;
begin
  perform my_profile();
  if st is null or st not in ('undergrad','postbacc','grad','gap_year','applying','other') then st := null; end if;
  if g is null or g not in ('woman','man','nonbinary') then g := null; end if;
  select coalesce(jsonb_agg(h), '[]'::jsonb) into hrs from (
    select distinct h from jsonb_array_elements_text(
      case when jsonb_typeof(p #> '{prefs,hours}') = 'array' then p #> '{prefs,hours}' else '[]'::jsonb end) h
    where h in ('early','day','evening','late')) x;
  pf := jsonb_strip_nulls(jsonb_build_object(
    'noise', case when p #>> '{prefs,noise}' in ('quiet','collab','social') then p #>> '{prefs,noise}' end,
    'format', case when p #>> '{prefs,format}' in ('partner','pod','group','table') then p #>> '{prefs,format}' end,
    'hours', hrs,
    'match', case when p #>> '{prefs,match}' in ('anyone','same') then p #>> '{prefs,match}' end));
  update profiles set
    display_name = case when p ? 'name' then pr_clean(p->>'name', 40) else display_name end,
    stage = case when p ? 'stage' then st else stage end,
    gender = case when p ? 'gender' then g else gender end,
    prefs = case when p ? 'prefs' then pf else prefs end,
    tz = case when p ? 'tz' then pr_clean(p->>'tz', 60) else tz end,
    agreed_at = case when p->'agree' = 'true'::jsonb and agreed_at is null then now() else agreed_at end,
    updated_at = now()
  where id = u;
  return my_profile();
end $$;

-- ---------------------------------------------------------------- floors and tables
create or replace function public.sit_down(p_floor text, p_avoid bigint default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u uuid := pr_uid();
  p profiles;
  r rooms;
  want_same boolean;
begin
  p := pr_ready(u);
  if p_floor is null or p_floor not in ('quiet','collab','social') then raise exception 'Unknown floor.'; end if;
  want_same := coalesce(p.prefs->>'match', 'anyone') = 'same';
  if want_same and p.gender is null then
    raise exception 'To use same-gender matching, add your gender in your profile first. It is never shown to anyone.';
  end if;
  perform pg_advisory_xact_lock(hashtext('pr-floor-' || p_floor));
  delete from presence where last_seen < now() - interval '150 seconds';
  select t.* into r
    from rooms t
    left join lateral (select count(*) as c from presence s where s.room_id = t.id and s.user_id <> u) k on true
   where t.kind = 'table' and t.floor = p_floor and t.id is distinct from p_avoid
     and k.c < t.capacity
     and (k.c = 0 or coalesce(case when want_same then t.only_gender = p.gender
                                   else (t.only_gender is null or t.only_gender = p.gender) end, false))
     and not exists (select 1 from presence s where s.room_id = t.id and s.user_id <> u and pr_blocked(u, s.user_id))
   order by (k.c > 0) desc, k.c desc, t.n asc
   limit 1;
  if not found then
    insert into rooms (kind, floor, n, capacity, only_gender)
    values ('table', p_floor, coalesce((select max(n) from rooms where kind = 'table' and floor = p_floor), 0) + 1, 6,
            case when want_same then p.gender end)
    returning * into r;
  elsif not exists (select 1 from presence s where s.room_id = r.id and s.user_id <> u) then
    update rooms set only_gender = case when want_same then p.gender end where id = r.id returning * into r;
  end if;
  perform pr_seat(u, r);
  return pr_room_json(r);
end $$;

create or replace function public.enter_hall() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid(); p profiles; r rooms;
begin
  p := pr_ready(u);
  perform pg_advisory_xact_lock(hashtext('pr-hall'));
  delete from presence where last_seen < now() - interval '150 seconds';
  select * into r from rooms where kind = 'hall' order by id limit 1;
  if not found then
    insert into rooms (kind, floor, capacity) values ('hall', 'quiet', 40) returning * into r;
  end if;
  if (select count(*) from presence s where s.room_id = r.id and s.user_id <> u) >= r.capacity then
    raise exception 'The Study Hall is full right now. Try a table on the Quiet floor.';
  end if;
  perform pr_seat(u, r);
  return pr_room_json(r);
end $$;

create or replace function public.heartbeat(p_room bigint, p_goal text default null, p_done boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u uuid := pr_uid();
  r rooms;
  g text := pr_clean(p_goal, 80);
  d boolean := coalesce(p_done, false) and pr_clean(p_goal, 80) is not null;
  lid bigint;
begin
  if exists (select 1 from profiles where id = u and suspended_until > now()) then
    delete from presence where user_id = u;
    return jsonb_build_object('gone', true, 'reason', 'paused');
  end if;
  update presence set last_seen = now(), goal = g, goal_done = d where user_id = u and room_id = p_room;
  if not found then return jsonb_build_object('gone', true, 'reason', 'moved'); end if;
  select * into r from rooms where id = p_room;
  if r.ends_at is not null and now() > r.ends_at + interval '10 minutes' then
    delete from presence where user_id = u;
    return jsonb_build_object('gone', true, 'reason', 'ended');
  end if;
  select id into lid from study_log
   where user_id = u and room_id = p_room and last_seen > now() - interval '5 minutes' order by id desc limit 1;
  if lid is null then
    insert into study_log (user_id, room_id, floor, kind, goal, goal_done) values (u, r.id, r.floor, r.kind, g, d);
  else
    update study_log set last_seen = now(), goal = g, goal_done = d where id = lid;
  end if;
  if r.kind in ('partner','pod','group') and now() >= r.starts_at then
    update bookings set status = 'attended' where room_id = r.id and user_id = u and status = 'booked';
  end if;
  return pr_room_state(u, r);
end $$;

create or replace function public.leave_room() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid(); rid bigint;
begin
  select room_id into rid from presence where user_id = u;
  if rid is null then return; end if;
  update study_log set last_seen = now()
   where id = (select id from study_log where user_id = u and room_id = rid and last_seen > now() - interval '5 minutes' order by id desc limit 1);
  delete from presence where user_id = u;
end $$;

create or replace function public.floor_counts() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'quiet', count(*) filter (where r.floor = 'quiet' and r.kind = 'table'),
    'collab', count(*) filter (where r.floor = 'collab' and r.kind = 'table'),
    'social', count(*) filter (where r.floor = 'social' and r.kind = 'table'),
    'hall', count(*) filter (where r.kind = 'hall'),
    'rooms', count(*) filter (where r.kind in ('partner','pod','group')))
  from presence s join rooms r on r.id = s.room_id
  where s.last_seen > now() - interval '150 seconds'
$$;

-- ---------------------------------------------------------------- study rooms (booked)
create or replace function public.book_room(
  p_start timestamptz, p_minutes int, p_kind text, p_floor text,
  p_same boolean default false, p_private boolean default false, p_title text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u uuid := pr_uid();
  p profiles;
  r rooms;
  ends timestamptz;
  same boolean := coalesce(p_same, false);
  priv boolean := coalesce(p_private, false);
  matched boolean := false;
begin
  p := pr_ready(u);
  if p_kind is null or p_kind not in ('partner','pod','group') then raise exception 'Choose a 1-on-1, a pod, or a group.'; end if;
  if p_floor is null or p_floor not in ('quiet','collab','social') then raise exception 'Choose a floor.'; end if;
  if p_minutes is null or p_minutes not in (60, 120) then raise exception 'Rooms run for 1 or 2 hours.'; end if;
  if p_start is null or p_start < now() - interval '10 minutes' or p_start > now() + interval '14 days' then
    raise exception 'Pick a time in the next two weeks.';
  end if;
  if extract(second from p_start) <> 0 or (extract(minute from p_start)::int % 15) <> 0 then
    raise exception 'Rooms start on the hour or the half hour.';
  end if;
  if same and p.gender is null then
    raise exception 'To use same-gender matching, add your gender in your profile first. It is never shown to anyone.';
  end if;
  ends := p_start + make_interval(mins => p_minutes);
  if (select count(*) from bookings b join rooms x on x.id = b.room_id
       where b.user_id = u and b.status in ('booked','attended') and x.ends_at > now()) >= 8 then
    raise exception 'You have 8 rooms booked already. Cancel one to book another.';
  end if;
  if exists (select 1 from bookings b join rooms x on x.id = b.room_id
              where b.user_id = u and b.status in ('booked','attended') and x.starts_at < ends and x.ends_at > p_start) then
    raise exception 'You already have a room booked at that time.';
  end if;
  perform pg_advisory_xact_lock(hashtext('pr-book-' || to_char(p_start at time zone 'UTC', 'YYYYMMDDHH24MI')));
  if not priv then
    select t.* into r from rooms t
     where t.kind = p_kind and t.floor = p_floor and not t.private and t.starts_at = p_start and t.ends_at = ends
       and coalesce(case when same then t.only_gender = p.gender else (t.only_gender is null or t.only_gender = p.gender) end, false)
       and (select count(*) from bookings b where b.room_id = t.id and b.status in ('booked','attended')) < t.capacity
       and not exists (select 1 from bookings b where b.room_id = t.id and b.status in ('booked','attended') and pr_blocked(u, b.user_id))
       and not exists (select 1 from bookings b where b.room_id = t.id and b.user_id = u and b.status = 'removed')
     order by (select count(*) from bookings b join profiles q on q.id = b.user_id
                where b.room_id = t.id and b.status in ('booked','attended') and p.stage is not null and q.stage = p.stage) desc,
              (select count(*) from bookings b where b.room_id = t.id and b.status in ('booked','attended')) desc,
              t.id
     limit 1;
    matched := found;
  end if;
  if not matched then
    insert into rooms (kind, floor, capacity, starts_at, ends_at, private, code, title, created_by, only_gender)
    values (p_kind, p_floor, case p_kind when 'partner' then 2 when 'pod' then 4 else 6 end, p_start, ends, priv,
            case when priv then pr_code() end, case when priv then pr_clean(p_title, 40) end, u,
            case when same then p.gender end)
    returning * into r;
  end if;
  insert into bookings (room_id, user_id) values (r.id, u)
  on conflict (room_id, user_id) do update set status = 'booked';
  return jsonb_build_object('room', pr_room_json(r), 'matched', matched, 'code', r.code,
    'members', (select count(*) from bookings b where b.room_id = r.id and b.status in ('booked','attended')));
end $$;

create or replace function public.join_by_code(p_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid(); p profiles; r rooms;
begin
  p := pr_ready(u);
  select * into r from rooms where private and code = upper(btrim(coalesce(p_code, '')));
  if not found or r.ends_at < now() then raise exception 'That room code isn''t valid. Check it and try again.'; end if;
  perform pg_advisory_xact_lock(hashtext('pr-room-' || r.id));
  if exists (select 1 from bookings where room_id = r.id and user_id = u and status in ('booked','attended')) then
    return jsonb_build_object('room', pr_room_json(r), 'matched', true, 'code', r.code);
  end if;
  if exists (select 1 from bookings where room_id = r.id and user_id = u and status = 'removed')
     or exists (select 1 from bookings b where b.room_id = r.id and b.status in ('booked','attended') and pr_blocked(u, b.user_id)) then
    raise exception 'This room isn''t available to you.';
  end if;
  if r.only_gender is not null and r.only_gender is distinct from p.gender then
    raise exception 'This room is set to same-gender only.';
  end if;
  if (select count(*) from bookings b where b.room_id = r.id and b.status in ('booked','attended')) >= r.capacity then
    raise exception 'This room is full.';
  end if;
  if exists (select 1 from bookings b join rooms x on x.id = b.room_id
              where b.user_id = u and b.status in ('booked','attended') and x.starts_at < r.ends_at and x.ends_at > r.starts_at) then
    raise exception 'You already have a room booked at that time.';
  end if;
  insert into bookings (room_id, user_id) values (r.id, u)
  on conflict (room_id, user_id) do update set status = 'booked';
  return jsonb_build_object('room', pr_room_json(r), 'matched', true, 'code', r.code);
end $$;

create or replace function public.cancel_booking(p_room bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid();
begin
  update bookings b set status = 'cancelled'
   where b.room_id = p_room and b.user_id = u and b.status = 'booked'
     and exists (select 1 from rooms r where r.id = p_room and r.starts_at > now());
  if not found then raise exception 'That booking can''t be cancelled now.'; end if;
  delete from rooms r where r.id = p_room
    and not exists (select 1 from bookings b where b.room_id = r.id and b.status in ('booked','attended'));
end $$;

create or replace function public.my_bookings() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(y.x order by y.s), '[]'::jsonb) from (
    select r.starts_at as s, pr_room_json(r) || jsonb_build_object(
      'code', case when r.private then r.code end,
      'lead', r.private and r.created_by = auth.uid(),
      'members', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', q.id, 'name', q.display_name, 'stage', q.stage, 'founding', q.founding,
          'me', q.id = auth.uid(), 'reliability', pr_reliability(q.id)->'score') order by b2.created_at), '[]'::jsonb)
        from bookings b2 join profiles q on q.id = b2.user_id
        where b2.room_id = r.id and b2.status in ('booked','attended'))) as x
    from bookings b join rooms r on r.id = b.room_id
    where b.user_id = auth.uid() and b.status in ('booked','attended') and r.ends_at > now()
    order by r.starts_at
  ) y
$$;

-- Public rooms with a free seat in the next two days that this member could join.
create or replace function public.open_rooms() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(y.x order by y.s), '[]'::jsonb) from (
    select r.starts_at as s, jsonb_build_object(
      'starts_at', r.starts_at, 'minutes', round(extract(epoch from (r.ends_at - r.starts_at)) / 60),
      'kind', r.kind, 'floor', r.floor, 'same', r.only_gender is not null, 'capacity', r.capacity,
      'taken', (select count(*) from bookings b where b.room_id = r.id and b.status in ('booked','attended')),
      'stages', (select coalesce(jsonb_agg(q.stage), '[]'::jsonb) from bookings b join profiles q on q.id = b.user_id
                  where b.room_id = r.id and b.status in ('booked','attended') and q.stage is not null)) as x
    from rooms r, profiles me
    where me.id = auth.uid()
      and r.kind in ('partner','pod','group') and not r.private
      and r.starts_at > now() - interval '10 minutes' and r.starts_at < now() + interval '2 days'
      and (r.only_gender is null or r.only_gender = me.gender)
      and (select count(*) from bookings b where b.room_id = r.id and b.status in ('booked','attended')) < r.capacity
      and (select count(*) from bookings b where b.room_id = r.id and b.status in ('booked','attended')) > 0
      and not exists (select 1 from bookings b where b.room_id = r.id and b.user_id = me.id and b.status in ('booked','attended','removed'))
      and not exists (select 1 from bookings b where b.room_id = r.id and b.status in ('booked','attended') and pr_blocked(me.id, b.user_id))
    order by r.starts_at
    limit 30
  ) y
$$;

create or replace function public.enter_room(p_room bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid(); p profiles; r rooms;
begin
  p := pr_ready(u);
  select * into r from rooms where id = p_room and kind in ('partner','pod','group');
  if not found then raise exception 'That room doesn''t exist.'; end if;
  if not exists (select 1 from bookings where room_id = r.id and user_id = u and status in ('booked','attended')) then
    raise exception 'You don''t have a seat in this room.';
  end if;
  if now() < r.starts_at - interval '5 minutes' then raise exception 'This room opens 5 minutes before it starts.'; end if;
  if now() >= r.ends_at then raise exception 'This room has ended.'; end if;
  delete from presence where last_seen < now() - interval '150 seconds';
  perform pr_seat(u, r);
  return pr_room_json(r);
end $$;

-- ---------------------------------------------------------------- safety
create or replace function public.block_member(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid(); r rooms; kick jsonb; leave boolean := false;
begin
  if p_user is null or p_user = u then raise exception 'Choose another member.'; end if;
  if not exists (select 1 from profiles where id = p_user) then raise exception 'That member wasn''t found.'; end if;
  if (select count(*) from blocks where blocker = u and created_at > now() - interval '1 day') >= 15 then
    raise exception 'You''ve blocked many members today. Email hello@prerounds.org if you need help.';
  end if;
  insert into blocks (blocker, blocked) values (u, p_user) on conflict do nothing;
  select t.* into r from presence a join presence b on b.room_id = a.room_id join rooms t on t.id = a.room_id
   where a.user_id = u and b.user_id = p_user;
  if found and r.kind <> 'hall' then
    if r.private and r.created_by = p_user then
      perform pr_unseat(u, r.id, true);   -- it is their room, so the blocker is the one who leaves
      leave := true;
    else
      kick := pr_unseat(p_user, r.id, true);
    end if;
  end if;
  -- Never put the two together in rooms that haven't started yet.
  update bookings b set status = 'cancelled'
   where b.user_id = u and b.status = 'booked'
     and exists (select 1 from rooms x where x.id = b.room_id and x.starts_at > now() and x.private and x.created_by = p_user);
  update bookings b set status = 'removed'
   where b.user_id = p_user and b.status = 'booked'
     and exists (select 1 from rooms x where x.id = b.room_id and x.starts_at > now())
     and exists (select 1 from bookings mine where mine.room_id = b.room_id and mine.user_id = u and mine.status = 'booked');
  return jsonb_build_object('blocked', true, 'kick', kick, 'leave', leave);
end $$;

create or replace function public.unblock_member(p_user uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  delete from blocks where blocker = pr_uid() and blocked = p_user
$$;

create or replace function public.my_blocks() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', coalesce(q.display_name, 'Member')) order by b.created_at desc), '[]'::jsonb)
  from blocks b join profiles q on q.id = b.blocked where b.blocker = auth.uid()
$$;

create or replace function public.report_member(p_user uuid, p_reason text, p_room bigint default null, p_block boolean default true) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u uuid := pr_uid();
  target profiles;
  n1 int; n7 int;
  paused boolean := false;
  kick jsonb;
  blk jsonb;
begin
  if p_user is null or p_user = u then raise exception 'Choose another member.'; end if;
  select * into target from profiles where id = p_user;
  if not found then raise exception 'That member wasn''t found.'; end if;
  if (select count(*) from reports where reporter = u and created_at > now() - interval '1 day') >= 10 then
    raise exception 'You''ve sent many reports today. Email hello@prerounds.org so we can help directly.';
  end if;
  insert into reports (reporter, reporter_email, reported_user, reported_name, reason, room, reported_id, room_id)
  values (u, lower(coalesce(auth.jwt() ->> 'email', '')), 'm_' || p_user::text, coalesce(target.display_name, 'Member'),
          coalesce(pr_clean(p_reason, 200), 'Something else'),
          coalesce((select pr_room_json(x)->>'cid' from rooms x where x.id = p_room), 'unknown'), p_user, p_room);
  if target.role <> 'host' then
    select count(distinct reporter) into n1 from reports where reported_id = p_user and created_at > now() - interval '24 hours';
    select count(distinct reporter) into n7 from reports where reported_id = p_user and created_at > now() - interval '7 days';
    if n7 >= 3 then
      update profiles set suspended_until = greatest(coalesce(suspended_until, now()), now() + interval '7 days') where id = p_user;
      paused := true;
    elsif n1 >= 2 then
      update profiles set suspended_until = greatest(coalesce(suspended_until, now()), now() + interval '24 hours') where id = p_user;
      paused := true;
    end if;
  end if;
  if paused then kick := pr_unseat(p_user, null, false); end if;
  if coalesce(p_block, true) then
    blk := block_member(p_user);
    kick := coalesce(kick, nullif(blk->'kick', 'null'::jsonb));
  end if;
  return jsonb_build_object('reported', true, 'kick', kick, 'leave', coalesce((blk->>'leave')::boolean, false));
end $$;

create or replace function public.remove_member(p_user uuid, p_room bigint, p_pause_days int default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid(); r rooms; is_host boolean; kick jsonb;
begin
  select role = 'host' into is_host from profiles where id = u;
  select * into r from rooms where id = p_room;
  if not found then raise exception 'That room doesn''t exist.'; end if;
  if not (coalesce(is_host, false) or (r.private and r.created_by = u)) then raise exception 'Only the host can do that.'; end if;
  if p_user = u then raise exception 'Choose another member.'; end if;
  kick := pr_unseat(p_user, p_room, true);
  if coalesce(is_host, false) and coalesce(p_pause_days, 0) > 0 then
    update profiles set suspended_until = now() + make_interval(days => least(p_pause_days, 365)) where id = p_user and role <> 'host';
  elsif coalesce(is_host, false) and r.kind in ('table', 'hall') then
    -- Without this, a member removed from a floor table would simply be seated at the next table.
    update profiles set suspended_until = greatest(coalesce(suspended_until, now()), now() + interval '10 minutes')
     where id = p_user and role <> 'host';
  end if;
  return jsonb_build_object('removed', true, 'kick', kick);
end $$;

create or replace function public.host_overview() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid();
begin
  if not exists (select 1 from profiles where id = u and role = 'host') then raise exception 'Only the host can do that.'; end if;
  return jsonb_build_object(
    'members', (select count(*) from profiles),
    'active_week', (select count(distinct user_id) from study_log where started_at > now() - interval '7 days'),
    'reports', (select coalesce(jsonb_agg(z.x order by z.s desc), '[]'::jsonb) from (
        select r.created_at as s, jsonb_build_object('at', r.created_at, 'reason', r.reason, 'room', r.room,
          'reported_id', r.reported_id, 'reported', r.reported_name, 'reporter', coalesce(q.display_name, r.reporter_email)) as x
        from reports r left join profiles q on q.id = r.reporter
        where r.created_at > now() - interval '30 days' order by r.created_at desc limit 50) z),
    'paused', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', coalesce(display_name, 'Member'), 'until', suspended_until)), '[]'::jsonb)
                 from profiles where suspended_until > now()));
end $$;

create or replace function public.host_pause(p_user uuid, p_days int) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid := pr_uid(); kick jsonb;
begin
  if not exists (select 1 from profiles where id = u and role = 'host') then raise exception 'Only the host can do that.'; end if;
  if coalesce(p_days, 0) <= 0 then
    update profiles set suspended_until = null where id = p_user;
    return jsonb_build_object('paused', false);
  end if;
  update profiles set suspended_until = now() + make_interval(days => least(p_days, 365)) where id = p_user and role <> 'host';
  kick := pr_unseat(p_user, null, false);
  return jsonb_build_object('paused', true, 'kick', kick);
end $$;

-- ---------------------------------------------------------------- progress
create or replace function public.my_progress() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  u uuid := pr_uid();
  z text;
  today date;
  wk date;
  ds date[];
  d date;
  streak int := 0;
  res jsonb;
begin
  select coalesce(tz, 'America/New_York') into z from profiles where id = u;
  if z is null or not exists (select 1 from pg_timezone_names where name = z) then z := 'America/New_York'; end if;
  today := (now() at time zone z)::date;
  wk := date_trunc('week', now() at time zone z)::date;

  select array_agg(x.d) into ds from (
    select (started_at at time zone z)::date as d
    from study_log where user_id = u
    group by 1 having sum(extract(epoch from (last_seen - started_at))) >= 600) x;
  d := today;
  if ds is not null and not (d = any(ds)) then d := today - 1; end if;
  while ds is not null and d = any(ds) loop streak := streak + 1; d := d - 1; end loop;

  with s as (
    select started_at, extract(epoch from (last_seen - started_at)) / 60.0 as mins, goal, goal_done, floor, kind,
           (started_at at time zone z)::date as d
    from study_log where user_id = u and last_seen - started_at >= interval '1 minute'
  )
  select jsonb_build_object(
    'total_minutes', round(coalesce((select sum(mins) from s), 0)),
    'week_minutes', round(coalesce((select sum(mins) from s where s.d >= wk), 0)),
    'today_minutes', round(coalesce((select sum(mins) from s where s.d = today), 0)),
    'sessions', (select count(*) from s),
    'goals_set', (select count(distinct (s.d, s.goal)) from s where s.goal is not null),
    'goals_done', (select count(distinct (s.d, s.goal)) from s where s.goal is not null and s.goal_done),
    'streak', streak,
    'weeks', (select jsonb_agg(jsonb_build_object(
                'start', w::date,
                'minutes', round(coalesce((select sum(mins) from s where s.d >= w::date and s.d < w::date + 7), 0)),
                'goals_done', (select count(distinct (s.d, s.goal)) from s where s.d >= w::date and s.d < w::date + 7 and s.goal is not null and s.goal_done)
              ) order by w)
              from generate_series(wk - 49, wk, interval '7 days') w),
    'recent', (select coalesce(jsonb_agg(y.x order by y.at desc), '[]'::jsonb) from (
                select s.started_at as at, jsonb_build_object('at', s.started_at, 'minutes', round(s.mins), 'floor', s.floor, 'kind', s.kind,
                                          'goal', s.goal, 'done', s.goal_done) as x
                from s order by s.started_at desc limit 8) y),
    'reliability', pr_reliability(u)
  ) into res;
  return res;
end $$;

-- ---------------------------------------------------------------- who may call what
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'pr\_%' or p.proname in (
      'my_profile','save_profile','sit_down','enter_hall','heartbeat','leave_room','floor_counts','book_room','join_by_code',
      'cancel_booking','my_bookings','open_rooms','enter_room','block_member','unblock_member','my_blocks','report_member',
      'remove_member','host_overview','host_pause','my_progress'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not like 'pr\_%' then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;
grant execute on function public.floor_counts() to anon;

notify pgrst, 'reload schema';
