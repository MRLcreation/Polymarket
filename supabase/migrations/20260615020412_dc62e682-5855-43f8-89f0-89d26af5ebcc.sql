
revoke execute on function public.seed_paper_wallets(uuid) from public, authenticated, anon;
grant execute on function public.seed_paper_wallets(uuid) to service_role;

create or replace function public.ensure_my_paper_wallets()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  perform public.seed_paper_wallets(auth.uid());
end$$;

revoke execute on function public.ensure_my_paper_wallets() from public, anon;
grant execute on function public.ensure_my_paper_wallets() to authenticated;
