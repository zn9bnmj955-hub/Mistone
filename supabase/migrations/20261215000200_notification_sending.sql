-- Notifications sent twice (constat 41): a row is now reserved before it is
-- sent. New status "sending" + the time of the reservation. The value is added
-- in its own migration: a new enum value cannot be used in the transaction
-- that creates it (claim_notifications, next migration).
alter type public.notification_status add value if not exists 'sending' after 'queued';
alter table public.notifications add column claimed_at timestamptz;
