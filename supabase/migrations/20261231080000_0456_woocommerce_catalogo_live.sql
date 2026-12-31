-- Legacy tenants keep synchronized products; newly connected stores can opt
-- into live lookups. Never delete prior catalog data or storage.
alter table public.woocommerce_connections
  add column if not exists catalog_mode text not null default 'sync'
  check (catalog_mode in ('sync', 'live'));

create or replace function public.fn_claim_woocommerce(p_org uuid, p_token timestamptz)
returns boolean language sql security definer set search_path = public as $$
  with claimed as (
    update public.woocommerce_connections set lease_until = p_token
    where organization_id = p_org and enabled and catalog_mode = 'sync' and next_run_at <= now()
      and (lease_until is null or lease_until < now()) returning 1
  ) select exists(select 1 from claimed);
$$;
revoke execute on function public.fn_claim_woocommerce(uuid,timestamptz) from public, anon, authenticated;
grant execute on function public.fn_claim_woocommerce(uuid,timestamptz) to service_role;
notify pgrst, 'reload schema';
