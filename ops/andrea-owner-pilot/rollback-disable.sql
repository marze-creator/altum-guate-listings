
-- Run after stopping new owner-pilot runners. Do not remove marker/trigger, appointments, audit or history.
begin;
set local lock_timeout='3s';
update public.andrea_visit_pilot_allowlist set revoked_at=coalesce(revoked_at,clock_timestamp())
 where singleton;
commit;
-- Check RPC returns false for owner; service lease returns no rows; inspect Google by deterministic event ID for in-flight requests.
-- Re-opening requires a new epoch and dates. Existing requests cannot become active again through a fresh epoch.
