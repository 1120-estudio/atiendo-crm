-- Preserve buyer text as the source of truth when a prepaid receipt arrives
-- just after confirmation. No payment, stock or outgoing effects are added.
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
      and (
        (p_method='cod' and m.id=(select newest.id from public.messages newest where newest.organization_id=p_org
                and newest.conversation_id=p_conversation and newest.direction='inbound' and newest.metadata->>'crm_hidden_at' is null
                order by newest.sent_at desc,newest.id desc limit 1))
        or (p_method='prepaid' and exists (
          -- Allow at most one recent uncaptioned attachment. A later text
          -- (including a changed order), another contact, hidden anchor or
          -- ambiguous ordering cannot authorize or override this source.
          select 1 from (
            select count(*) as n, bool_and(
              newer.contact_id=m.contact_id and newer.type in ('image','document')
              and nullif(btrim(newer.body),'') is null
              and (newer.sent_at,newer.created_at)>(m.sent_at,m.created_at)
              and newer.sent_at<=m.sent_at+interval '2 minutes'
              and newer.created_at between m.created_at and m.created_at+interval '2 minutes'
            ) as allowed
            from (
              select n.contact_id,n.type,n.body,n.sent_at,n.created_at
              from public.messages n
              where n.organization_id=p_org and n.conversation_id=p_conversation
                and n.direction='inbound' and n.metadata->>'crm_hidden_at' is null and n.id<>m.id
                and ((n.sent_at,n.created_at)>=(m.sent_at,m.created_at) or n.created_at>m.created_at)
              limit 2
            ) newer
          ) suffix
          where suffix.n=0 or (suffix.n=1 and suffix.allowed)
        ))
      ))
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
