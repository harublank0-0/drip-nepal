-- T-PERF-001: the switches of a shop that is open, and none of the seed's own traces: the jobs its
-- API calls sent, its sessions and its rate limits. The jobs would otherwise be the first load.

INSERT INTO platform_settings (key, value)
VALUES ('chat_enabled', 'true'::jsonb), ('checkout_enabled', 'true'::jsonb)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

DELETE FROM pgboss.job;
DELETE FROM sessions;
DELETE FROM rate_limits;
DROP SCHEMA load_seed CASCADE;
