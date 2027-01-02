-- PreRounds: the Thursday Study Hall is quiet by default, but members may unmute whenever they choose.
--
-- The hall keeps its place on the Quiet floor, but it now opens with the room type that allows sound
-- (pr_talk) instead of the one that cannot send sound at all (pr_quiet). Members still arrive muted.
-- Quiet floor tables and Quiet study rooms are unchanged: nobody can use a microphone there.
--
-- Safe to run more than once. Run after 001, 002 and 003.
create or replace function public.pr_room_json(r public.rooms) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'room_id', r.id, 'kind', r.kind, 'floor', r.floor, 'capacity', r.capacity,
    'label', case r.kind when 'table' then 'Table ' || r.n when 'hall' then 'Founding Study Hall'
               else coalesce(r.title, case r.kind when 'partner' then '1-on-1 room' when 'pod' then 'Study pod' else 'Group room' end) end,
    'cid', (case when r.floor = 'quiet' and r.kind <> 'hall' then 'pr_quiet' else 'pr_talk' end) || ':' || r.floor || '-'
           || (case r.kind when 'table' then 't' when 'hall' then 'h' else 'r' end) || r.id,
    'starts_at', r.starts_at, 'ends_at', r.ends_at, 'only_gender', r.only_gender, 'private', r.private)
$$;
