-- Notifications sent twice (constat 41): dispatchQueued runs after every
-- action and every minute (cron); both used to read the same "queued" rows.
-- claim_notifications reserves the rows atomically ("for update skip locked"):
-- two senders running at the same time never get the same row.
--
-- A row stays "sending" only while it is being sent. If the sender died
-- (function stopped by the host, crash), the row goes back in the queue after
-- 5 minutes; that lost try counts as an attempt, and after 5 attempts the row
-- is given up ("failed", error "stalled") so that it never loops forever.
-- Same rule for push and fallback emails. Server only (service role).
create index notifications_sending_claimed_at on public.notifications (claimed_at) where status = 'sending';

create or replace function public.claim_notifications(p_tournament uuid default null, p_limit int default 200)
returns table (
  id uuid,
  channel public.notification_channel,
  template text,
  title text,
  body text,
  url text,
  email text,
  attempts int,
  push_subscription_id uuid,
  endpoint text,
  p256dh text,
  auth text
)
language sql volatile security definer set search_path = '' as $$
  with stalled as (
    update public.notifications n
    set status = 'failed', attempts = n.attempts + 1, error = 'stalled', claimed_at = null
    where n.status = 'sending'
      and n.claimed_at < now() - interval '5 minutes'
      and n.attempts + 1 >= 5
      and (p_tournament is null or n.tournament_id = p_tournament)
  ),
  picked as (
    select n.id
    from public.notifications n
    where (
        (n.status = 'queued' and n.scheduled_for <= now())
        or (n.status = 'sending' and n.claimed_at < now() - interval '5 minutes' and n.attempts + 1 < 5)
      )
      and (p_tournament is null or n.tournament_id = p_tournament)
    order by n.created_at, n.id
    limit greatest(1, least(coalesce(p_limit, 200), 500))
    for update of n skip locked
  ),
  claimed as (
    update public.notifications n
    set status = 'sending',
        claimed_at = now(),
        attempts = n.attempts + (case when n.status = 'sending' then 1 else 0 end)
    from picked
    where n.id = picked.id
    returning n.*
  )
  select c.id, c.channel, c.template, c.title, c.body, c.url, c.email, c.attempts,
         c.push_subscription_id, s.endpoint, s.p256dh, s.auth
  from claimed c
  left join public.push_subscriptions s on s.id = c.push_subscription_id
  order by c.created_at, c.id
$$;

revoke execute on function public.claim_notifications(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_notifications(uuid, int) to service_role;
