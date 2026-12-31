-- Short-lived, one-use server quotation for a human order with live WooCommerce.
-- This is NOT a catalogue. Only selected sale lines are stored, and the order
-- copies them into its immutable sales snapshot. The browser cannot mint quotes.
create table if not exists public.retail_order_live_quotes (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null,
  actor_id uuid not null references auth.users(id) on delete cascade,
  requested_items jsonb not null,
  priced jsonb not null,
  expires_at timestamptz not null,
  primary key (organization_id, request_id, actor_id)
);
alter table public.retail_order_live_quotes enable row level security;
revoke all on public.retail_order_live_quotes from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.retail_order_live_quotes to service_role;
create index if not exists retail_order_live_quotes_expiry on public.retail_order_live_quotes(organization_id, expires_at);

create or replace function public.fn_retail_price_items(p_org uuid,p_items jsonb)
returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $fn$
declare
  line jsonb;
  product public.catalog_products%rowtype;
  qty integer;
  product_total bigint := 0;
  order_lines jsonb := '[]'::jsonb;
begin
  -- Never use a stale imported Woo catalogue when the tenant chose live mode.
  -- The autonomous legacy draft path has no trusted live quote; fail closed.
  if exists (select 1 from public.woocommerce_connections where organization_id=p_org and catalog_mode='live')
  then raise exception 'live_quote_required' using errcode='22023'; end if;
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

-- Only called by the existing scoped, authenticated order command.
create or replace function public.fn_retail_price_items_for_command(p_org uuid,p_request uuid,p_items jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = public, pg_temp as $fn$
declare
  snapshot jsonb;
begin
  if not exists (select 1 from public.woocommerce_connections where organization_id=p_org and catalog_mode='live')
  then return public.fn_retail_price_items(p_org,p_items); end if;
  delete from public.retail_order_live_quotes
    where organization_id=p_org and request_id=p_request and actor_id=auth.uid()
      and requested_items=p_items and expires_at>statement_timestamp()
    returning priced into snapshot;
  if not found then raise exception 'live_quote_required' using errcode='22023'; end if;
  return snapshot;
end;
$fn$;
revoke execute on function public.fn_retail_price_items_for_command(uuid,uuid,jsonb) from public, anon, authenticated, service_role;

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
    priced := public.fn_retail_price_items_for_command(p_org,p_request,p_payload->'items');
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
