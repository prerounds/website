-- Update for databases that already ran 001_member_area.sql (run once in the Supabase SQL editor).
-- 1. When a host removes someone from a floor table or the Study Hall, that member is paused for
--    10 minutes, so the removal holds instead of seating them at the next table.
-- 2. The message a paused member sees no longer assumes a report was the reason.
-- It only replaces two functions. It does not touch any table or any data.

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

notify pgrst, 'reload schema';
