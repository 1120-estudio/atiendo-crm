-- Internal retail order workflow. No dependency on imported orders, leads,
-- external providers, messaging, inventory writes, or storefront events.
create table if not exists public.retail_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  method text not null check (method in ('prepaid','cod')),
  delivery text not null check (delivery in ('shipping','pickup')),
  delivery_message_id uuid references public.messages(id) on delete set null,
  receipt_message_id uuid references public.messages(id) on delete set null,
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 20),
  product_cents bigint not null check (product_cents >= 0),
  shipping_ready boolean not null default true,
  source_message_id uuid references public.messages(id) on delete set null,
  shipping_cents bigint not null check (shipping_cents between 0 and 100000000),
  order_total_cents bigint generated always as (product_cents + shipping_cents) stored,
  currency text not null check (currency = 'CRC'),
  stage text not null default 'draft' check (stage in ('draft','confirmed','dispatched','delivered','cancelled')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','paid','reversed')),
  attention_reason text check (length(attention_reason) between 1 and 240),
  invoice text check (length(invoice) between 1 and 100),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  updated_at timestamptz not null default now(),
  version integer not null default 1 check (version > 0)
);

-- One work lane per order. Attention deliberately takes precedence. The
-- all-orders tab still includes cancelled and completed orders.
alter table public.retail_orders add column if not exists lane text generated always as (
  case
    when stage = 'cancelled' then 'done'
    when attention_reason is not null then 'attention'
    when payment_status = 'reversed' then 'done'
    when stage = 'draft' and method = 'prepaid' and receipt_message_id is not null then 'verify'
    when stage = 'draft' then 'confirm'
    when stage = 'delivered' and method = 'cod' and payment_status = 'unpaid' then 'collect'
    when stage in ('confirmed','dispatched') then 'dispatch'
    else 'done'
  end
) stored;

create unique index if not exists retail_orders_source_unique
  on public.retail_orders(organization_id, source_message_id) where source_message_id is not null;
create unique index if not exists retail_orders_invoice_unique
  on public.retail_orders(organization_id, lower(invoice)) where invoice is not null;
create unique index if not exists retail_orders_receipt_unique
  on public.retail_orders(organization_id, receipt_message_id) where receipt_message_id is not null;
create index if not exists retail_orders_org_created_idx
  on public.retail_orders(organization_id, created_at desc, id desc);
create index if not exists retail_orders_org_inbox_idx
  on public.retail_orders(organization_id, conversation_id, created_at desc);
create index if not exists retail_orders_org_lane_idx
  on public.retail_orders(organization_id, lane, created_at desc, id desc);
create index if not exists retail_orders_org_confirmed_idx
  on public.retail_orders(organization_id, confirmed_at) where confirmed_at is not null;

-- Immutable command journal. For collection/reversal this is also the cash
-- ledger, with attribution to the actual human and local effective date.
create table if not exists public.retail_order_events (
  request_id uuid not null,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null references public.retail_orders(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null,
  cash_kind text check (cash_kind in ('collection','reversal')),
  product_cents bigint not null default 0 check (product_cents >= 0),
  shipping_cents bigint not null default 0 check (shipping_cents >= 0),
  effective_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  reason text check (length(reason) <= 240),
  primary key (organization_id, request_id)
);
create index if not exists retail_order_events_report_idx
  on public.retail_order_events(organization_id,effective_at,order_id) where cash_kind is not null;

alter table public.retail_orders enable row level security;
alter table public.retail_order_events enable row level security;
revoke all on public.retail_orders, public.retail_order_events from public, anon, authenticated, service_role;
grant select on public.retail_orders, public.retail_order_events to authenticated, service_role;

drop policy if exists tenant_isolation_retail_orders_all on public.retail_orders;
create policy tenant_isolation_retail_orders_all on public.retail_orders for select using (
  organization_id in (select public.fn_user_org_ids()) and (
    exists (select 1 from public.conversations c
            where c.id = retail_orders.conversation_id and c.organization_id = retail_orders.organization_id)
    or (conversation_id is null and public.fn_role_at_least(organization_id, 'manager'))
  )
);
drop policy if exists tenant_isolation_retail_order_events_all on public.retail_order_events;
create policy tenant_isolation_retail_order_events_all on public.retail_order_events for select using (
  exists (select 1 from public.retail_orders o
          where o.id = retail_order_events.order_id and o.organization_id = retail_order_events.organization_id)
);

-- Private helper: exact active CRC variant only. The server never trusts a
-- price, subtotal or product label from either a browser or the AI.
create or replace function public.fn_retail_price_items(p_org uuid,p_items jsonb)
returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $fn$
declare
  line jsonb;
  product public.catalog_products%rowtype;
  qty integer;
  product_total bigint := 0;
  order_lines jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'invalid_items' using errcode='22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 20 then
    raise exception 'invalid_items' using errcode='22023';
  end if;
    for line in select value from jsonb_array_elements(p_items) loop
      qty := (line->>'quantity')::integer;
      select * into product from public.catalog_products cp where cp.organization_id=p_org
        and cp.codigo=line->>'sku' and cp.ativo and cp.moeda='CRC'
        and cp.preco_cents between 1 and 1000000000 and cp.woo_disponivel is distinct from false;
      if not found or qty is null or qty not between 1 and 100 or
         (product.controla_estoque and product.quantidade < qty)
      then raise exception 'invalid_product' using errcode='22023'; end if;
      if order_lines @> jsonb_build_array(jsonb_build_object('sku',product.codigo))
      then raise exception 'duplicate_product' using errcode='22023'; end if;
      product_total := product_total + product.preco_cents * qty;
      order_lines := order_lines || jsonb_build_array(jsonb_build_object(
        'sku',product.codigo,'name',product.nome,'quantity',qty,'unit_cents',product.preco_cents));
    end loop;
  return jsonb_build_object('items',order_lines,'product_cents',product_total);
end;
$fn$;
revoke execute on function public.fn_retail_price_items(uuid,jsonb) from public, anon, authenticated, service_role;

create or replace function public.fn_retail_order_command(
 p_org uuid, p_request uuid, p_action text, p_payload jsonb
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  u uuid := auth.uid();
  r text := public.fn_user_role_in_org(p_org);
  s jsonb := public.fn_support_context();
  o public.retail_orders%rowtype;
  c public.conversations%rowtype;
  event_row public.retail_order_events%rowtype;
  receipt uuid;
  delivery_ref uuid;
  locked_order uuid;
  ship bigint;
  priced jsonb;
  note text := nullif(btrim(p_payload->>'note'), '');
  cash text;
  at_time timestamptz;
begin
  if u is null or coalesce(r,'') not in ('agent','manager','admin')
     or (s is not null and (s->>'status' <> 'active' or s->>'access_mode' <> 'full'
                             or s->>'organization_id' <> p_org::text))
     or (coalesce(auth.jwt()->>'aal','aal1') <> 'aal2' and exists (
        select 1 from auth.mfa_factors f where f.user_id=u and f.factor_type='totp' and f.status='verified'))
  then raise exception 'not_allowed' using errcode='42501'; end if;

  if p_request is null or jsonb_typeof(p_payload) is distinct from 'object'
  then raise exception 'invalid_input' using errcode='22023'; end if;

  -- Serialize retries of a command; different commands serialize on the order.
  perform pg_advisory_xact_lock(hashtextextended(p_org::text || ':' || p_request::text, 0));
  select * into event_row from public.retail_order_events where organization_id=p_org and request_id=p_request;
  if p_action='create' and event_row.request_id is null then
    locked_order := null;
    c.id := (p_payload->>'conversation_id')::uuid;
  else
    locked_order := coalesce(event_row.order_id, (p_payload->>'order_id')::uuid);
    select * into o from public.retail_orders where id=locked_order and organization_id=p_org for update;
    if not found then raise exception 'not_found' using errcode='P0002'; end if;
    c.id := o.conversation_id;
  end if;

  if c.id is not null then
    -- Mirror inbox scope in the privileged mutation (RLS handles reads).
    -- Lock assignment while acting so a concurrent transfer cannot race it.
    select conv.* into c from public.conversations conv
      where conv.id=c.id and conv.organization_id=p_org and not conv.is_group and exists (
        select 1 from public.fn_escopos_leitura_inbox() sc where sc.org_id=p_org and
        (sc.acesso_total or conv.assigned_to_user_id=u or (sc.fila and conv.assigned_to_user_id is null)))
      for share;
    if not found then raise exception 'not_found' using errcode='P0002'; end if;
  elsif locked_order is null or r not in ('manager','admin') then
    raise exception 'not_found' using errcode='P0002';
  end if;

  if event_row.request_id is not null then
    if event_row.actor_id is distinct from u or event_row.action <> p_action or
       (p_action <> 'create' and event_row.order_id is distinct from (p_payload->>'order_id')::uuid) or
       (p_action = 'create' and o.conversation_id is distinct from (p_payload->>'conversation_id')::uuid)
    then raise exception 'idempotency_conflict' using errcode='PT409'; end if;
    return event_row.order_id;
  end if;

  if p_action <> 'create' and o.version is distinct from (p_payload->>'version')::integer
  then raise exception 'stale_version' using errcode='PT409'; end if;

  receipt := (p_payload->>'receipt_message_id')::uuid;
  delivery_ref := (p_payload->>'delivery_message_id')::uuid;
  if receipt is not null and not exists (
    select 1 from public.messages m where m.organization_id=p_org and m.conversation_id=c.id
      and m.id=receipt and m.direction='inbound' and m.type in ('image','document')
      and m.metadata->>'crm_hidden_at' is null and coalesce(nullif(m.media_storage_path,''),nullif(m.media_url,'')) is not null)
  then raise exception 'invalid_receipt' using errcode='22023'; end if;
  if delivery_ref is not null and not exists (
    select 1 from public.messages m where m.organization_id=p_org and m.conversation_id=c.id
      and m.id=delivery_ref and m.direction='inbound' and m.type in ('text','location')
      and m.metadata->>'crm_hidden_at' is null)
  then raise exception 'invalid_delivery_message' using errcode='22023'; end if;

  at_time := coalesce((p_payload->>'effective_at')::timestamptz, statement_timestamp());
  if at_time > statement_timestamp() + interval '1 minute' or at_time < '2000-01-01T00:00:00Z'
  then raise exception 'invalid_date' using errcode='22023'; end if;

  if p_action='create' then
    if coalesce(p_payload->>'method','') not in ('cod','prepaid') or
       coalesce(p_payload->>'delivery','') not in ('shipping','pickup') or
       jsonb_typeof(p_payload->'items') is distinct from 'array'
    then raise exception 'invalid_input' using errcode='22023'; end if;
    if jsonb_array_length(p_payload->'items') not between 1 and 20
    then raise exception 'invalid_items' using errcode='22023'; end if;
    ship := (p_payload->>'shipping_cents')::bigint;
    if ship is null or ship not between 0 and 100000000 or
       (p_payload->>'delivery'='pickup' and ship <> 0)
    then raise exception 'invalid_shipping' using errcode='22023'; end if;
    priced := public.fn_retail_price_items(p_org,p_payload->'items');
    if p_payload->>'method'='cod' and receipt is not null
    then raise exception 'invalid_receipt' using errcode='22023'; end if;
    insert into public.retail_orders(organization_id,conversation_id,method,delivery,delivery_message_id,
        receipt_message_id,items,product_cents,shipping_cents,currency,created_by)
      values(p_org,c.id,p_payload->>'method',p_payload->>'delivery',delivery_ref,
        receipt,priced->'items',(priced->>'product_cents')::bigint,ship,'CRC',u) returning * into o;
  else
    if o.stage='cancelled' then raise exception 'invalid_stage' using errcode='PT409'; end if;
    case p_action
      when 'receipt' then
        if o.stage <> 'draft' or o.method <> 'prepaid' or receipt is null
        then raise exception 'invalid_stage' using errcode='PT409'; end if;
        o.receipt_message_id := receipt;
      when 'delivery_details' then
        if o.stage <> 'draft' or delivery_ref is null
        then raise exception 'invalid_stage' using errcode='PT409'; end if;
        o.delivery_message_id := delivery_ref;
        if p_payload ? 'shipping_cents' then
          ship := (p_payload->>'shipping_cents')::bigint;
          if ship is null or ship not between 0 and 100000000 or (o.delivery='pickup' and ship<>0)
          then raise exception 'invalid_shipping' using errcode='22023'; end if;
          o.shipping_cents := ship; o.shipping_ready := true;
        end if;
      when 'confirm' then
        if o.stage <> 'draft' or o.method <> 'cod' or o.attention_reason is not null or
           (o.delivery = 'shipping' and (o.delivery_message_id is null or not o.shipping_ready))
        then raise exception 'invalid_stage' using errcode='PT409'; end if;
        o.stage := 'confirmed'; o.confirmed_at := statement_timestamp();
      when 'collect' then
        if o.attention_reason is not null or not (
          (o.method='prepaid' and o.stage='draft' and o.payment_status='unpaid' and o.receipt_message_id is not null
            and (o.delivery='pickup' or (o.delivery_message_id is not null and o.shipping_ready)))
          or (o.method='cod' and o.stage='delivered' and o.payment_status='unpaid'))
        then raise exception 'invalid_stage' using errcode='PT409'; end if;
        if (p_payload->>'amount_cents')::bigint is distinct from o.order_total_cents then
          o.attention_reason := 'amount_mismatch';
        else
          cash := 'collection'; o.payment_status := 'paid';
          if o.method='prepaid' then
            o.stage := 'confirmed'; o.confirmed_at := statement_timestamp();
          end if;
        end if;
      when 'dispatch' then
        if o.stage <> 'confirmed' or o.delivery <> 'shipping' or o.attention_reason is not null
        then raise exception 'invalid_stage' using errcode='PT409'; end if;
        o.stage := 'dispatched';
      when 'deliver' then
        if o.attention_reason is not null or not (o.stage='dispatched'
          or (o.stage='confirmed' and o.delivery='pickup'))
        then raise exception 'invalid_stage' using errcode='PT409'; end if;
        o.stage := 'delivered';
      when 'issue' then
        if note is null or length(note)>240 then raise exception 'invalid_note' using errcode='22023'; end if;
        o.attention_reason := note;
      when 'resolve' then
        if o.attention_reason is null then raise exception 'invalid_stage' using errcode='PT409'; end if;
        o.attention_reason := null;
      when 'cancel' then
        if o.payment_status='paid' or (o.stage='delivered' and r not in ('manager','admin')) or note is null
        then raise exception 'invalid_stage' using errcode='PT409'; end if;
        o.stage := 'cancelled'; o.attention_reason := null;
      when 'reverse' then
        if r not in ('manager','admin') then raise exception 'not_allowed' using errcode='42501'; end if;
        if o.payment_status <> 'paid' or note is null or at_time < (
          select max(e.effective_at) from public.retail_order_events e
          where e.organization_id=p_org and e.order_id=o.id and e.cash_kind='collection')
        then raise exception 'invalid_stage' using errcode='PT409'; end if;
        cash := 'reversal'; o.payment_status := 'reversed'; o.attention_reason := note;
      when 'invoice' then
        if o.confirmed_at is null or nullif(btrim(p_payload->>'invoice'),'') is null
          or length(btrim(p_payload->>'invoice'))>100
        then raise exception 'invalid_input' using errcode='22023'; end if;
        o.invoice := btrim(p_payload->>'invoice');
      else raise exception 'invalid_action' using errcode='22023';
    end case;
    update public.retail_orders set receipt_message_id=o.receipt_message_id, delivery_message_id=o.delivery_message_id, stage=o.stage,
      payment_status=o.payment_status,attention_reason=o.attention_reason,invoice=o.invoice,
      shipping_cents=o.shipping_cents,shipping_ready=o.shipping_ready,
      confirmed_at=o.confirmed_at,version=o.version+1,updated_at=statement_timestamp()
      where id=o.id and organization_id=p_org;
  end if;

  insert into public.retail_order_events(request_id,organization_id,order_id,actor_id,action,
    cash_kind,product_cents,shipping_cents,effective_at,reason)
  values(p_request,p_org,o.id,u,p_action,cash,
    case when cash is not null then o.product_cents else 0 end,
    case when cash is not null then o.shipping_cents else 0 end,
    case when cash is not null then at_time else statement_timestamp() end, note);
  insert into public.api_audit_log(organization_id,actor_user_id,action,resource_type,resource_id,metadata)
  values (p_org,u,'retail_order.' || p_action,'retail_order',o.id,
    jsonb_build_object('command_id',p_request,'cash_kind',cash,'stage',o.stage,'payment_status',o.payment_status));
  return o.id;
end;
$fn$;
revoke execute on function public.fn_retail_order_command(uuid,uuid,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.fn_retail_order_command(uuid,uuid,text,jsonb) to authenticated;

-- Called only by the trusted runtime after a supported explicit inbound text.
-- Locks the conversation so concurrent jobs cannot both create a draft. The
-- customer message is referenced by ID only, never copied to the order or log.
create or replace function public.fn_create_agent_order_draft(
  p_org uuid,p_conversation uuid,p_agent uuid,p_source_message uuid,
  p_method text,p_delivery text,p_items jsonb
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  c public.conversations%rowtype;
  id_found uuid;
  priced jsonb;
begin
  if coalesce(p_method,'') not in ('prepaid','cod') or coalesce(p_delivery,'') not in ('shipping','pickup')
    or (p_method='cod' and p_delivery='pickup')
  then return null; end if;
  select * into c from public.conversations
    where id=p_conversation and organization_id=p_org and not is_group
      and status not in ('closed','archived','resolved')
      and assigned_to_user_id is null and assignee_kind is distinct from 'user'
      and coalesce(bot_silenced_until,'2000-01-01'::timestamptz)<=statement_timestamp()
    for update;
  if not found or not exists (
    select 1 from public.contacts person where person.id=c.contact_id and person.organization_id=p_org
      and not person.is_blocked and not person.is_anonymized and not person.force_human
  ) or not exists (
    select 1 from public.ai_agents a join public.ai_agent_versions v
      on v.id=a.published_version_id and v.agent_id=a.id and v.organization_id=p_org
    where a.id=p_agent and a.organization_id=p_org and a.archived_at is null
      and a.operation_mode='automatic' and a.paused_at is null
      and a.config->'order_drafts_enabled'='true'::jsonb and v.status='published')
  then return null; end if;

  select id into id_found from public.retail_orders where organization_id=p_org
    and conversation_id=p_conversation and source_message_id=p_source_message;
  if found then return id_found; end if;
  if not exists (
    select 1 from public.messages m where m.id=p_source_message and m.organization_id=p_org
      and m.conversation_id=p_conversation and m.contact_id=c.contact_id and m.type='text'
      and m.direction='inbound' and nullif(btrim(m.body),'') is not null and m.metadata->>'crm_hidden_at' is null
      and m.id=(select newest.id from public.messages newest where newest.organization_id=p_org
                and newest.conversation_id=p_conversation and newest.direction='inbound' and newest.metadata->>'crm_hidden_at' is null
                order by newest.sent_at desc,newest.id desc limit 1))
    or exists (select 1 from public.retail_orders where organization_id=p_org
                  and conversation_id=p_conversation and stage='draft')
  then return null; end if;
  priced := public.fn_retail_price_items(p_org,p_items);
  insert into public.retail_orders(organization_id,conversation_id,source_message_id,method,delivery,
      items,product_cents,shipping_cents,shipping_ready,currency)
    values(p_org,p_conversation,p_source_message,p_method,p_delivery,priced->'items',
      (priced->>'product_cents')::bigint,0,p_delivery='pickup','CRC') returning id into id_found;
  insert into public.retail_order_events(request_id,organization_id,order_id,action,effective_at)
    values(gen_random_uuid(),p_org,id_found,'agent_draft',statement_timestamp());
  insert into public.api_audit_log(organization_id,action,resource_type,resource_id,metadata)
    values(p_org,'retail_order.agent_draft','retail_order',id_found,
      jsonb_build_object('agent_id',p_agent,'source_message_id',p_source_message));
  return id_found;
end;
$fn$;
revoke execute on function public.fn_create_agent_order_draft(uuid,uuid,uuid,uuid,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.fn_create_agent_order_draft(uuid,uuid,uuid,uuid,text,text,jsonb) to service_role;

create or replace function public.fn_retail_order_performance(p_org uuid,p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path = public, pg_temp as $fn$
  with limits as (
    select p_from::timestamp at time zone 'America/Costa_Rica' as lo,
           (p_to+1)::timestamp at time zone 'America/Costa_Rica' as hi
    where p_to-p_from between 0 and 92
  ), days as (
    select (p_from+n)::date as day
    from limits, generate_series(0,p_to-p_from) as n
  ), counts as (
    select (o.confirmed_at at time zone 'America/Costa_Rica')::date as day,count(*) confirmed_orders
    from public.retail_orders o, limits l
    where o.organization_id=p_org and o.confirmed_at>=l.lo and o.confirmed_at<l.hi
    group by 1
  ), cash as (
    select (e.effective_at at time zone 'America/Costa_Rica')::date as day,
      count(*) filter(where e.cash_kind='collection') collected_orders,
      sum(e.product_cents) filter(where e.cash_kind='collection') product_cents,
      sum(e.shipping_cents) filter(where e.cash_kind='collection') shipping_cents,
      sum(e.product_cents+e.shipping_cents) filter(where e.cash_kind='reversal') reversed_cents
    from public.retail_order_events e, limits l
    where e.organization_id=p_org and e.cash_kind is not null and e.effective_at>=l.lo and e.effective_at<l.hi
    group by 1
  ), queues as (
    select count(*) filter(where lane='confirm') confirm, count(*) filter(where lane='verify') verify,
           count(*) filter(where lane='dispatch') dispatch, count(*) filter(where lane='collect') collect,
           count(*) filter(where lane='attention') attention
    from public.retail_orders where organization_id=p_org and lane<>'done'
  )
  select jsonb_build_object('days',
    coalesce((select jsonb_agg(jsonb_build_object('day',d.day,
        'confirmed_orders',coalesce(c.confirmed_orders,0),'collected_orders',coalesce(m.collected_orders,0),
        'product_cents',coalesce(m.product_cents,0),'shipping_cents',coalesce(m.shipping_cents,0),
        'reversed_cents',coalesce(m.reversed_cents,0),
        'net_cents',coalesce(m.product_cents,0)+coalesce(m.shipping_cents,0)-coalesce(m.reversed_cents,0))
      order by d.day) from days d left join counts c using(day) left join cash m using(day)), '[]'::jsonb),
    'queues',(select to_jsonb(q) from queues q));
$fn$;
revoke execute on function public.fn_retail_order_performance(uuid,date,date) from public, anon, authenticated, service_role;
grant execute on function public.fn_retail_order_performance(uuid,date,date) to authenticated;
