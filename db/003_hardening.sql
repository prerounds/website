-- Extra locks (run once in the Supabase SQL editor). It removes rights nobody uses and adds a flood
-- guard to the public sign-up form. It does not read, change or delete any existing data.

-- 1. Visitors and members reach the data only through the functions, so they need no rights on the
--    tables beyond the sign-up and report inserts that already exist.
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate, references, trigger on tables from anon, authenticated;

-- 2. The sign-up form is open to everyone by design. Cap how fast rows can be added, so a script
--    cannot fill the database. A real busy hour is far below this.
create or replace function public.pr_waitlist_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (select count(*) from waitlist where created_at > now() - interval '1 hour') >= 1000 then
    raise exception 'Sign-ups are busy right now. Please try again in a little while.';
  end if;
  return new;
end $$;
revoke all on function public.pr_waitlist_guard() from public, anon, authenticated;


create or replace trigger waitlist_guard before insert on public.waitlist
  for each row execute function public.pr_waitlist_guard();
