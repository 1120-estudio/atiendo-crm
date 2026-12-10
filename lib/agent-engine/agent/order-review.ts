import { currentExecutionBoundary, currentExecutionJob, guardServiceEffect } from '@/lib/atendimento/fronteira-server';
import type { Logger } from '../obs/logger';
import type { Queryable } from '../queue/queue';

function normalized(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** A review signal, not an order. Do not extract or trust prices, names or addresses. */
export function indicatesOrderReview(text: string, preceding: string | null): boolean {
  if (!text || text.length > 1500) return false;
  const full = normalized(text);
  const hasQuestion = /[?¿]/u.test(full);
  // A separate shipping question does not undo an explicit purchase statement.
  // A phrase framed as a question is not a commitment, nor is a conditional one.
  const declarative = hasQuestion ? full.match(/^(.*[.!])\s+¿[^?]+\?$/u)?.[1] : full;
  if (!declarative || /[?¿]/u.test(declarative)) return false;
  const body = declarative.replace(/[.!]+$/, '')
    .replace(/^(?:hola|buenos dias|buenas tardes|buenas noches|buenas)[,.! ]+/, '').replace(/^(?:listo|perfecto|de acuerdo)[,.!]+\s*/, '');
  if (/\b(?:cancel[oa]|no (?:quiero|confirmo|compro|lo quiero|lo mande)|pero|si (?:llega|hay|puede|tiene|me|es|esta)|cotiz(?:a|ar|acion))\b/.test(full)) return false;
  if (/(?:^|[.!]\s+)(?:confirmo (?:mi |el )?(?:pedido|compra)\b|quiero (?:comprar|pedir|ordenar)(?:\b|lo\b|la\b)|(?:me (?:lo|la) (?:llevo|quedo)|me quedo con|hagamos el pedido|mandeme(?:lo|la)|mandame(?:lo|la)|enviame(?:lo|la)|envieme(?:lo|la))\b)/.test(body)) return true;
  return Boolean(!hasQuestion && preceding && /^(?:si(?:[, ]+(?:confirmo(?: el pedido)?|correcto|por favor|esta bien))?|confirmo|todo correcto)$/.test(body) &&
    /¿(?:confirmas el pedido|confirmas tu pedido|te confirmo el pedido|procedemos con el pedido|hacemos el pedido|te preparo el pedido)\?\s*$/.test(normalized(preceding)));
}

export async function markOrderForReview(db: Queryable, log: Logger, input: {
  tenantId: string; contactId: string; conversationId: string; agentId: string; inboundMessageId: string;
}): Promise<void> {
  const job = currentExecutionJob();
  const scope = currentExecutionBoundary();
  if (!scope || job?.kind !== 'inbound_turn' || scope.organization_id !== input.tenantId ||
    scope.contact_id !== input.contactId || scope.conversation_id !== input.conversationId ||
    job.organization_id !== input.tenantId || job.contact_id !== input.contactId ||
    job.payload.conversation_id !== input.conversationId || job.payload.inbound_message_id !== input.inboundMessageId) return;
  try {
    const { rows } = await db.query<{ id: string; body: string | null; type: string; previous: string | null }>(
      `with anchor as (
        select id,body,type,sent_at,created_at,reply_to_message_id
        from public.messages
        where organization_id=$1 and conversation_id=$2 and contact_id=$3 and id=$4
          and direction='inbound' and type in ('text','image','document') and metadata->>'crm_hidden_at' is null
          and sent_at>=statement_timestamp()-interval '24 hours'
      ), candidates as (
        select anchor.*, 0 as priority from anchor
        union all
        select earlier.id,earlier.body,earlier.type,earlier.sent_at,earlier.created_at,earlier.reply_to_message_id,1
          from anchor join lateral (
            select id,body,sent_at,created_at,reply_to_message_id,direction,type
            from public.messages
            where organization_id=$1 and conversation_id=$2 and contact_id=$3
              and (sent_at,created_at,id)<(anchor.sent_at,anchor.created_at,anchor.id)
              and metadata->>'crm_hidden_at' is null
            order by sent_at desc,created_at desc,id desc limit 1
          ) earlier on true
          where earlier.direction='inbound' and earlier.type='text'
            and (anchor.type='text' or nullif(btrim(anchor.body),'') is null)
            and earlier.sent_at>=anchor.sent_at-interval '2 minutes'
            and earlier.created_at between anchor.created_at-interval '2 minutes' and anchor.created_at
      )
      select current_msg.id,current_msg.body,current_msg.type,
        case when prior.direction='outbound' and prior.sent_via='ai'
          and (current_msg.reply_to_message_id is null or current_msg.reply_to_message_id=prior.id)
          and prior.type='text' and prior.status in ('sent','delivered','read') then prior.body end as previous
      from candidates current_msg left join lateral (
        select id,direction,sent_via,type,status,body from public.messages
        where organization_id=$1 and conversation_id=$2 and contact_id=$3
          and (sent_at,created_at,id)<(current_msg.sent_at,current_msg.created_at,current_msg.id)
          and sent_at >= current_msg.sent_at-interval '24 hours' and metadata->>'crm_hidden_at' is null
        order by sent_at desc,created_at desc,id desc limit 1
      ) prior on true order by current_msg.priority`,
      [input.tenantId,input.conversationId,input.contactId,input.inboundMessageId],
    );
    const [anchor, earlier] = rows;
    const canReanchor = anchor?.type === 'text'
      ? /^(?:muchas |mil )?gracias[.!]*$/.test(normalized(anchor.body ?? ''))
      : anchor != null && !anchor.body?.trim();
    const m = anchor?.type === 'text' && anchor.body && indicatesOrderReview(anchor.body, anchor.previous) ? anchor :
      canReanchor && earlier?.body && indicatesOrderReview(earlier.body, earlier.previous) ? earlier : null;
    if (!m) return;
    await guardServiceEffect();
    await db.query('select public.fn_mark_retail_order_review($1::uuid,$2::uuid,$3::uuid,$4::uuid)', [
      input.tenantId,input.conversationId,input.agentId,m.id,
    ]);
  } catch {
    log.warn('pedido: no se pudo marcar para revisión');
  }
}
