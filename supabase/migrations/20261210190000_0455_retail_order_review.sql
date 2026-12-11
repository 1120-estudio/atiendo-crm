-- Review inbox, deliberately separate from orders, payments and reporting.
create table if not exists public.retail_order_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  source_message_id uuid not null references public.messages(id) on delete cascade,
  created_at timestamptz not null default now(),
  verified_at timestamptz,
  verified_by uuid references auth.users(id) on delete set null,
  unique (organization_id, source_message_id)
);
create unique index if not exists retail_order_reviews_one_pending
  on public.retail_order_reviews(organization_id,conversation_id) where verified_at is null;
create index if not exists retail_order_reviews_queue
  on public.retail_order_reviews(organization_id,created_at desc,id desc) where verified_at is null;
alter table public.retail_order_reviews enable row level security;
revoke all on public.retail_order_reviews from public, anon, authenticated, service_role;
grant select on public.retail_order_reviews to authenticated, service_role;
drop policy if exists retail_order_reviews_visible on public.retail_order_reviews;
create policy retail_order_reviews_visible on public.retail_order_reviews for select using (
  organization_id in (select public.fn_user_org_ids()) and exists (
    select 1 from public.conversations c where c.id=retail_order_reviews.conversation_id
      and c.organization_id=retail_order_reviews.organization_id
  )
);

create or replace function public.fn_mark_retail_order_review(p_org uuid,p_conv uuid,p_agent uuid,p_message uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $f$
declare r uuid; msg_time timestamptz;
begin
  -- Serialize with verification and other writes for this same chat.
  perform 1 from public.conversations c join public.contacts ct
    on ct.id=c.contact_id and ct.organization_id=c.organization_id
    where c.id=p_conv and c.organization_id=p_org and not c.is_group
      and c.status not in ('closed','archived','resolved')
      and c.assigned_to_user_id is null and c.assignee_kind is distinct from 'user'
      and coalesce(c.bot_silenced_until,'2000-01-01'::timestamptz)<=statement_timestamp()
      and not ct.is_blocked and not ct.is_anonymized and not ct.force_human
    for update of c;
  if not found or not exists (
    select 1 from public.ai_agents a join public.ai_agent_versions v
      on v.id=a.published_version_id and v.agent_id=a.id and v.organization_id=p_org
    where a.id=p_agent and a.organization_id=p_org and a.archived_at is null
      and a.operation_mode='automatic' and a.paused_at is null
      and a.config->'order_drafts_enabled'='true'::jsonb and v.status='published'
  ) then return null; end if;
  select m.created_at into msg_time from public.messages m join public.conversations c
    on c.id=m.conversation_id and c.organization_id=m.organization_id and c.contact_id=m.contact_id
    where m.id=p_message and m.organization_id=p_org and m.conversation_id=p_conv
      and m.direction='inbound' and m.type='text' and nullif(btrim(m.body),'') is not null
      and m.metadata->>'crm_hidden_at' is null;
  if not found then return null; end if;
  select id into r from public.retail_order_reviews where organization_id=p_org
    and conversation_id=p_conv and (verified_at is null or source_message_id=p_message)
    order by verified_at nulls first limit 1;
  if found then return r; end if;
  if exists(select 1 from public.retail_order_reviews
    where organization_id=p_org and conversation_id=p_conv and verified_at>=msg_time)
  then return null; end if;
  insert into public.retail_order_reviews(organization_id,conversation_id,source_message_id)
    values(p_org,p_conv,p_message) returning id into r;
  return r;
end;
$f$;
revoke all on function public.fn_mark_retail_order_review(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.fn_mark_retail_order_review(uuid,uuid,uuid,uuid) to service_role;

-- Enforce the same advisor scope as order mutations.
create or replace function public.fn_verify_retail_order_review(p_org uuid,p_review uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $f$
declare u uuid:=auth.uid(); c uuid; s jsonb:=public.fn_support_context();
begin
  if u is null or coalesce(public.fn_user_role_in_org(p_org),'') not in ('agent','manager','admin')
    or (s is not null and (s->>'status' <> 'active' or s->>'access_mode' <> 'full'
      or s->>'organization_id' <> p_org::text))
    or (coalesce(auth.jwt()->>'aal','aal1') <> 'aal2' and exists (
      select 1 from auth.mfa_factors f where f.user_id=u and f.factor_type='totp' and f.status='verified'))
  then return false; end if;
  select conversation_id into c from public.retail_order_reviews where organization_id=p_org and id=p_review;
  if not found then return false; end if;
  perform 1 from public.conversations conv where conv.id=c and conv.organization_id=p_org and not conv.is_group
    and exists (select 1 from public.fn_escopos_leitura_inbox() sc where sc.org_id=p_org
      and (sc.acesso_total or conv.assigned_to_user_id=u or (sc.fila and conv.assigned_to_user_id is null)))
    for update of conv;
  if not found then return false; end if;
  update public.retail_order_reviews set verified_at=statement_timestamp(),verified_by=u
    where organization_id=p_org and id=p_review and verified_at is null;
  return true;
end;
$f$;
revoke all on function public.fn_verify_retail_order_review(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.fn_verify_retail_order_review(uuid,uuid) to authenticated;
