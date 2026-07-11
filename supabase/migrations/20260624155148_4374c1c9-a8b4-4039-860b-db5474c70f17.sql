DO $$ BEGIN
  PERFORM cron.unschedule('reconcile-polymarket-orders');
EXCEPTION WHEN OTHERS THEN NULL; END $$;

SELECT cron.schedule(
  'reconcile-polymarket-orders',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--7adc9ca5-6b03-4ce7-81d4-537b3ce7af88.lovable.app/api/public/reconcile-orders',
    headers := '{"Content-Type":"application/json","apikey":"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzYmRleGZpYXBldWtoaHljdnRxeW16Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE5NTQ2OTAsImV4cCI6MjA5NzUzMDY5MH0.qvUha-MUxIlLOTy9Xczp5_EFmDAUlVx4u21fmiBnipQ"}'::jsonb,
    body := '{}'::jsonb
  );
  $$
);