-- Automatic first draw (constat 43): tournaments are taken in order of their
-- draw time, and a failed attempt (e.g. not enough teams) is remembered so
-- that abandoned tournaments no longer block the others. A failed tournament
-- is tried again as soon as it changes (registration, check-in...: its
-- state_version moves), otherwise after a growing delay (5 min, 10, 20... up
-- to 6 h). Server only: no policy, the table is read and written by the
-- service role through the functions below.
create table public.auto_draw_attempts (
  tournament_id uuid primary key references public.tournaments (id) on delete cascade,
  failures int not null default 0,
  last_failed_at timestamptz not null default now(),
  failed_version int not null,
  last_error text
);
alter table public.auto_draw_attempts enable row level security;

-- Tournaments due for their automatic first draw, never-failed first, then by
-- draw time (earliest first).
create or replace function public.due_auto_draws(p_code text default null, p_limit int default 20)
returns table (id uuid, short_code text, state_version int)
language sql stable security definer set search_path = '' as $$
  select t.id, t.short_code, t.state_version
  from public.tournaments t
  left join public.auto_draw_attempts a on a.tournament_id = t.id
  where t.status in ('published', 'registration_closed', 'check_in')
    and t.short_code is not null
    and (p_code is null or t.short_code = p_code)
    and t.config->>'autoDrawAt' is not null
    and t.config->>'autoDrawAt' <= to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    and not exists (select 1 from public.rounds r where r.tournament_id = t.id)
    and (
      a.tournament_id is null
      or t.state_version <> a.failed_version
      or a.last_failed_at + least(interval '5 minutes' * power(2, least(a.failures, 10) - 1), interval '6 hours') <= now()
    )
  order by (a.tournament_id is not null), t.config->>'autoDrawAt', t.id
  limit greatest(1, least(p_limit, 100))
$$;

create or replace function public.record_auto_draw_failure(p_tournament uuid, p_version int, p_error text)
returns void language sql security definer set search_path = '' as $$
  insert into public.auto_draw_attempts as a (tournament_id, failures, last_failed_at, failed_version, last_error)
  values (p_tournament, 1, now(), p_version, left(p_error, 200))
  on conflict (tournament_id) do update set
    failures = a.failures + 1,
    last_failed_at = now(),
    failed_version = excluded.failed_version,
    last_error = excluded.last_error
$$;

revoke all on table public.auto_draw_attempts from anon, authenticated;
revoke execute on function public.due_auto_draws(text, int) from public, anon, authenticated;
revoke execute on function public.record_auto_draw_failure(uuid, int, text) from public, anon, authenticated;
grant execute on function public.due_auto_draws(text, int) to service_role;
grant execute on function public.record_auto_draw_failure(uuid, int, text) to service_role;
