CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- Replace any prior schedule
DO $$ BEGIN
  PERFORM cron.unschedule('poll-onchain-deposits');
EXCEPTION WHEN OTHERS THEN NULL; END $$;

SELECT cron.schedule(
  'poll-onchain-deposits',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--dexfiapeukhhycvtqymz.lovable.app/api/public/poll-deposits',
    headers := '{"Content-Type":"application/json","apikey":"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRleGZpYXBldWtoaHljdnRxeW16Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE5NTQ2OTAsImV4cCI6MjA5NzUzMDY5MH0.qvUha-MUxIlLOTy9Xczp5_EFmDAUlVx4u21fmiBnipQ"}'::jsonb,
    body := '{}'::jsonb
  );
  $$
);