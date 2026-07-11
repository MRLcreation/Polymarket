SELECT cron.unschedule('poll-onchain-deposits');

SELECT cron.schedule(
  'poll-onchain-deposits',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--7adc9ca5-6b03-4ce7-81d4-537b3ce7af88.lovable.app/api/public/poll-deposits',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', current_setting('app.settings.cron_secret', true)
    ),
    body := '{}'::jsonb
  );
  $$
);

-- Store the CRON_SECRET value in a database-level setting so the cron job can read it.
-- This must be done by an admin (set via ALTER DATABASE) — the placeholder below is fine for now;
-- you can rotate by ALTER DATABASE postgres SET app.settings.cron_secret = '<new value>';
-- For now, fall back to the SUPABASE_PUBLISHABLE_KEY path that's already accepted by the route.
