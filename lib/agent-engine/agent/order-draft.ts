import {
  currentExecutionBoundary, currentExecutionJob, guardServiceEffect,
} from '@/lib/atendimento/fronteira-server';
import type { Logger } from '../obs/logger';
import type { Queryable } from '../queue/queue';

export interface OrderDraftIntent {
  method: 'prepaid' | 'cod';
  delivery: 'shipping' | 'pickup';
  items: Array<{ sku: string; quantity: number }>;
}

// This is a high-precision shortcut, not a classifier for all ways to buy.
// The message must stand on its own: no loose "sí", historic prices, quote,
// prior turn, arbitrary text fields or typed evidence chosen by the model.
const CONFIRM = /^(?:s[ií][,:]\s*)?(?:confirmo(?: (?:la compra|el pedido)(?: de)?)?|quiero (?:comprar|pedir|ordenar)|hago (?:la compra|el pedido)(?: de)?)\s*:?\s+/i;
const PAYMENTS = [
  { method: 'cod', regex: /(?:pago\s+)?contra\s*entrega/ },
  { method: 'prepaid', regex: /(?:pago\s+anticipado|por\s+(?:sinpe(?:\s+m[oó]vil)?|transferencia(?:\s+bancaria)?)|pago\s+por\s+(?:sinpe(?:\s+m[oó]vil)?|transferencia(?:\s+bancaria)?))/ },
] as const;
const DELIVERIES = [
  { delivery: 'shipping', regex: /(?:con\s+env[ií]o|para\s+env[ií]o|env[ií]o\s+a\s+domicilio|entrega\s+a\s+domicilio|a\s+domicilio)/ },
  { delivery: 'pickup', regex: /(?:retiro\s+en\s+tienda|para\s+retirar\s+en\s+tienda|retiro\s+personal|recoger\s+en\s+tienda)/ },
] as const;
const ITEM = /^(\d{1,2})\s+(?:(?:x|unidades?\s+de(?:l)?)\s+)?((?=[a-z\d_-]*[a-z])(?=[a-z\d_-]*\d)[a-z\d][a-z\d_-]{1,59})$/i;

function normalize(input: string): string {
  return input.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '').trim();
}

export function parseOrderDraftIntent(body: string): OrderDraftIntent | null {
  if (body.length > 350 || /[?¿¡]/.test(body)) return null;
  const normalized = normalize(body);
  const confirmed = CONFIRM.exec(normalized);
  if (!confirmed) return null;

  const remainder = normalized.slice(confirmed[0].length);
  for (const { method, regex: payment } of PAYMENTS) {
    for (const { delivery, regex: fulfillment } of DELIVERIES) {
      // Match the ENTIRE sentence. E.g. a customer's "si es contra entrega…"
      // or "... sin envío" is not an explicit choice of both conditions.
      const sep = '[,; ]+(?:y )?';
      const options = new RegExp(
        `^(.*?)${sep}(?:(?:${payment.source})${sep}(?:${fulfillment.source})|(?:${fulfillment.source})${sep}(?:${payment.source}))$`,
        'i',
      ).exec(remainder);
      if (!options?.[1] || (method === 'cod' && delivery === 'pickup')) continue;
      const items: OrderDraftIntent['items'] = [];
      const seen = new Set<string>();
      for (const line of options[1].split(/[,;]\s*|\s+y\s+/i)) {
        const match = ITEM.exec(line.trim());
        if (!match?.[1] || !match[2]) return null;
        const quantity = Number(match[1]);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) return null;
        // Preserve the typed code. Silent case/variant rewriting can select
        // a different catalogue row. Refuse case-insensitive repeat entries.
        const sku = match[2];
        const normalizedSku = sku.toUpperCase();
        if (seen.has(normalizedSku)) return null;
        seen.add(normalizedSku);
        items.push({ sku, quantity });
      }
      if (!items.length || items.length > 10) return null;
      return { method, delivery, items };
    }
  }
  return null;
}

// The customer can give details in separate messages. Only an explicit yes
// immediately after a delivered order recap authorizes using those details.
export const ORDER_RECAP_INSTRUCTION = `Si ya corresponde pedir la confirmación final de un pedido y verificaste el producto/variante en el catálogo, incorpora al resumen habitual estas cuatro líneas consecutivas al final del mismo mensaje de texto:
Pedido: 2 x SF123
Pago: contra entrega
Entrega: con envío
¿Confirmás el pedido?
El código y cantidad son ejemplos: reemplázalos por los reales, y para varios productos usa “2 x CÓDIGO, 1 x OTRO-CÓDIGO”. Para prepago usa “pago anticipado”; para retiro “retiro en tienda”. Conserva los nombres de los productos, importes y datos de entrega en el resumen normal antes de esas líneas. No agregues otras preguntas a ese mensaje. Usa lo que el cliente dijo en todo el chat, sin pedirle que escriba un código o repita los datos. No uses este formato para cotizaciones, ni si no sabes el código exacto, la cantidad o la modalidad. El cliente puede responder “sí” o “confirmo”. Si ya dio una confirmación válida, no la vuelvas a pedir ni digas que se confirmó un pago, se guardó o se despachó algo solo por esa respuesta.`;

const RECAP_YES = /^(?:s[ií](?:[, ]+(?:confirmo(?: el pedido)?|correcto|est[aá] bien))?|confirmo(?: el pedido)?|(?:todo )?correcto)$/i;

export function parseConfirmedOrderRecap(body: string, previous: string | null): OrderDraftIntent | null {
  if (!previous || body.length > 60 || !RECAP_YES.test(normalize(body))) return null;
  const lines = previous.trim().split(/\r?\n/).slice(-4);
  if (lines.length !== 4) return null;
  const [items, payment, delivery, confirm] = lines.map(line => line.trim());
  if (!confirm || !/^¿Confirm[aá]s el pedido\?$/i.test(confirm)) return null;
  const itemList = /^Pedido:[ \t]+(.+)$/i.exec(items ?? '')?.[1];
  const method = /^Pago:[ \t]+(.+)$/i.exec(payment ?? '')?.[1];
  const fulfillment = /^Entrega:[ \t]+(.+)$/i.exec(delivery ?? '')?.[1];
  if (!itemList || !method || !fulfillment) return null;
  return parseOrderDraftIntent(`Confirmo el pedido de ${itemList}, ${method}, ${fulfillment}`);
}

interface RuntimeDraftInput {
  enabled: boolean;
  acceptedReply: boolean;
  tenantId: string;
  contactId: string;
  conversationId: string;
  inboundMessageId: string;
  agentId: string;
}

/**
 * The live inbound worker's internal hook. No agent prompt tool, bytes from
 * inbound media, address copy, tracking event or write into the legacy ledger.
 * The restricted DB routine owns exact catalogue/stock and source validation,
 * idempotency, delivery price review and creation of an unpaid draft only.
 */
export async function captureOrderDraft(
  db: Queryable,
  log: Logger,
  input: RuntimeDraftInput,
): Promise<boolean> {
  if (!input.enabled || !input.acceptedReply) return false;
  const boundary = currentExecutionBoundary();
  const job = currentExecutionJob();
  if (
    !boundary || !job || job.kind !== 'inbound_turn' ||
    boundary.organization_id !== input.tenantId ||
    boundary.contact_id !== input.contactId ||
    boundary.conversation_id !== input.conversationId ||
    job.organization_id !== input.tenantId ||
    job.contact_id !== input.contactId ||
    job.payload.inbound_message_id !== input.inboundMessageId ||
    job.payload.conversation_id !== input.conversationId
  ) return false;

  try {
    // A receipt-only job may have superseded the confirmation in the event
    // drain. The receipt is just an anchor: only the adjacent buyer text,
    // after a delivered AI recap, can authorize a prepaid draft.
    const { rows } = await db.query<{
      source_id: string; body: string | null; previous_recap: string | null; from_attachment: boolean;
    }>(
      `with anchor as (
         select id, body, type, sent_at, created_at from public.messages
         where organization_id=$1 and conversation_id=$2 and id=$3
           and contact_id=$4 and direction='inbound'
           and metadata->>'crm_hidden_at' is null
       ), source as (
         select anchor.id,anchor.body,anchor.sent_at,anchor.created_at,false as from_attachment
           from anchor where anchor.type='text'
         union all
         select earlier.id,earlier.body,earlier.sent_at,earlier.created_at,true
           from anchor join lateral (
             select id,body,sent_at,created_at,direction,type from public.messages
             where organization_id=$1 and conversation_id=$2 and contact_id=$4
               and metadata->>'crm_hidden_at' is null
               and (sent_at,created_at,id)<(anchor.sent_at,anchor.created_at,anchor.id)
             order by sent_at desc,created_at desc,id desc limit 1
           ) earlier on true
           where anchor.type in ('image','document') and nullif(btrim(anchor.body),'') is null
             and earlier.direction='inbound' and earlier.type='text'
             and earlier.sent_at>=anchor.sent_at-interval '2 minutes'
             and earlier.created_at between anchor.created_at-interval '2 minutes' and anchor.created_at
       )
       select source.id as source_id,source.body,source.from_attachment,
          case when prior.direction='outbound' and prior.sent_via='ai'
          and (prior.sent_at,prior.created_at)<(source.sent_at,source.created_at)
          and prior.type='text' and prior.status in ('sent','delivered','read')
          then prior.body end as previous_recap
       from source left join lateral (
         select direction,sent_via,type,status,body,sent_at,created_at from public.messages
         where organization_id=$1 and conversation_id=$2 and contact_id=$4
           and (sent_at,created_at,id)<(source.sent_at,source.created_at,source.id)
           and sent_at >= source.sent_at - interval '24 hours'
           and metadata->>'crm_hidden_at' is null
         order by sent_at desc, created_at desc, id desc limit 1
       ) prior on true`,
      [input.tenantId, input.conversationId, input.inboundMessageId, input.contactId],
    );
    const message = rows[0];
    if (!message?.body) return false;
    const confirmed = parseConfirmedOrderRecap(message.body, message.previous_recap);
    const draft = message.from_attachment ? confirmed : parseOrderDraftIntent(message.body) ?? confirmed;
    if (!draft || (message.from_attachment && draft.method !== 'prepaid')) return false;
    await guardServiceEffect();
    const result = await db.query<{ id: string | null }>(
      'select public.fn_create_agent_order_draft($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,$7::jsonb) as id',
      [
        input.tenantId, input.conversationId, input.agentId, message.source_id,
        draft.method, draft.delivery, JSON.stringify(draft.items),
      ],
    );
    return Boolean(result.rows[0]?.id);
  } catch (error) {
    // Do not retry an already accepted WhatsApp reply, or put the customer's
    // message / SQL error details in logs. The advisor can still register it.
    log.warn('pedido: rascunho automático não disponível (atendimento preservado)', {
      error_kind: error instanceof Error && error.name === 'StaleServiceBoundaryError' ? 'stale' : 'unavailable',
    });
    return false;
  }
}
