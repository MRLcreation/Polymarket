// Supabase Edge Function: paper-tick
// Invoked by pg_cron every minute to trigger the server-side paper trading tick.
// Calls the TanStack Start app's /api/public/paper-tick endpoint with the CRON_SECRET.
//
// Required env vars (set in Supabase dashboard → Edge Functions → paper-tick):
//   APP_URL      — public URL of the deployed app (e.g. https://your-app.com)
//   CRON_SECRET  — shared secret matching the app's CRON_SECRET env var

Deno.serve(async (_req: Request) => {
  const appUrl = Deno.env.get("APP_URL");
  const cronSecret = Deno.env.get("CRON_SECRET");

  if (!appUrl || !cronSecret) {
    console.error("[paper-tick-fn] Missing APP_URL or CRON_SECRET");
    return new Response(
      JSON.stringify({ ok: false, error: "Missing APP_URL or CRON_SECRET configuration" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 50_000);
  try {
    const res = await fetch(`${appUrl}/api/public/paper-tick`, {
      method: "POST",
      headers: {
        "x-cron-secret": cronSecret,
        "Content-Type": "application/json",
      },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const body = await res.json();
    console.log("[paper-tick-fn] result:", JSON.stringify(body));
    return new Response(
      JSON.stringify({ ok: res.ok, status: res.status, ...body }),
      { status: res.ok ? 200 : res.status, headers: { "Content-Type": "application/json" } },
    );
  } catch (e) {
    clearTimeout(timer);
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[paper-tick-fn] fetch failed:", msg);
    return new Response(
      JSON.stringify({ ok: false, error: msg }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
});
