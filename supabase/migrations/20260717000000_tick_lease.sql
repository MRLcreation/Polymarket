-- Cross-process tick mutual exclusion.
--
-- The engine's in-process lock cannot stop two PROCESSES (dev server, worker
-- loop, cron) from ticking the same user in the same instant. Observed result:
-- identical duplicate entries in the same second (2x BUY YES 510 @ 0.750 on
-- one market) — every entry gate passed in BOTH processes because each one
-- checked state before the other had written. Postgres is the only arbiter
-- every process already shares, so the lease lives here.
--
-- claim_tick_lease is a single atomic statement: INSERT .. ON CONFLICT with a
-- conditional UPDATE. Exactly one caller can hold a user's lease at a time;
-- an expired lease is claimable; the current holder may renew. Returns true
-- iff the caller now holds the lease.

create table if not exists public.tick_leases (
  user_id uuid primary key,
  holder text not null,
  expires_at timestamptz not null
);

alter table public.tick_leases enable row level security;
-- No RLS policies on purpose: only the service role (which bypasses RLS)
-- may touch leases. Clients have no business reading or writing them.

create or replace function public.claim_tick_lease(
  p_user_id uuid,
  p_holder text,
  p_ttl_ms integer
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed boolean;
begin
  insert into tick_leases as t (user_id, holder, expires_at)
  values (p_user_id, p_holder, now() + make_interval(secs => p_ttl_ms / 1000.0))
  on conflict (user_id) do update
    set holder = excluded.holder,
        expires_at = excluded.expires_at
    where t.expires_at < now() or t.holder = excluded.holder
  returning true into claimed;
  return coalesce(claimed, false);
end;
$$;

create or replace function public.release_tick_lease(
  p_user_id uuid,
  p_holder text
) returns void
language sql
security definer
set search_path = public
as $$
  delete from tick_leases where user_id = p_user_id and holder = p_holder;
$$;

revoke all on function public.claim_tick_lease(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.release_tick_lease(uuid, text) from public, anon, authenticated;
