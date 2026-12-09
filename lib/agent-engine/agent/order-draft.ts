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
    // Unlike loadInboundBodyForJob, refuse any derived text (media, OCR,
    // transcription, document or image captions). Read the job's ID, not a
    // message selected from the context / controlled by the model.
    const { rows } = await db.query<{ body: string | null }>(
      `select body from public.messages
       where organization_id=$1 and conversation_id=$2 and id=$3
         and contact_id=$4 and direction='inbound' and type='text'`,
      [input.tenantId, input.conversationId, input.inboundMessageId, input.contactId],
    );
    const body = rows[0]?.body;
    const draft = body ? parseOrderDraftIntent(body) : null;
    if (!draft) return false;
    await guardServiceEffect();
    const result = await db.query<{ id: string | null }>(
      'select public.fn_create_agent_order_draft($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,$7::jsonb) as id',
      [
        input.tenantId, input.conversationId, input.agentId, input.inboundMessageId,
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
