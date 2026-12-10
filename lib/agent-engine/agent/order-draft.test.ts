import { describe, expect, it, vi } from 'vitest';
import { withServiceJob } from '@/lib/atendimento/fronteira-server';
import { agentConfigPatchSchema, agentConfigSchema } from '@/lib/ai/guardrails-schema';
import { captureOrderDraft, parseOrderDraftIntent, parseConfirmedOrderRecap } from './order-draft';
import type { JobRow, Queryable } from '../queue/queue';
import type { Logger } from '../obs/logger';

const org = 'a984fdfd-f8aa-4fef-a274-13bf98e8abc1';
const conversation = 'a984fdfd-f8aa-4fef-a274-13bf98e8abc2';
const agent = 'a984fdfd-f8aa-4fef-a274-13bf98e8abc3';
const inbound = 'a984fdfd-f8aa-4fef-a274-13bf98e8abc4';
const contact = 'a984fdfd-f8aa-4fef-a274-13bf98e8abc5';
const draftId = 'a984fdfd-f8aa-4fef-a274-13bf98e8abc6';
const boundary = {
  organization_id: org,
  contact_id: contact,
  conversation_id: conversation,
  service_revision: 2,
  demanda_id: null,
  demanda_revision: null,
};
const job: JobRow = {
  id: 'a984fdfd-f8aa-4fef-a274-13bf98e8abc7', kind: 'inbound_turn',
  organization_id: org, contact_id: contact, source_event_id: null,
  payload: { service_boundary: boundary, inbound_message_id: inbound, conversation_id: conversation },
  status: 'running', priority: 5, run_after: new Date(), attempts: 1, max_attempts: 3,
  last_error: null, locked_by: 'test', locked_at: new Date(), created_at: new Date(),
};
const allowed = {
  enabled: true, acceptedReply: true, tenantId: org, contactId: contact,
  conversationId: conversation, inboundMessageId: inbound, agentId: agent,
};
const purchase = 'Sí, confirmo el pedido de 2 x SF1692, pago contra entrega, con envío.';
const expected = { method: 'cod', delivery: 'shipping', items: [{ sku: 'SF1692', quantity: 2 }] };

describe('candidate input: explicit human text, no model-derived guess', () => {
  it('extracts exact SKU, quantity, method and shipping intent, never money', () => {
    expect(parseOrderDraftIntent(purchase)).toEqual(expected);
    expect(parseOrderDraftIntent('Quiero comprar 2 unidades de sf123-v21 y 1 SF124, retiro en tienda, por SINPE móvil.')).toEqual({
      method: 'prepaid', delivery: 'pickup',
      items: [{ sku: 'sf123-v21', quantity: 2 }, { sku: 'SF124', quantity: 1 }],
    });
  });

  it.each([
    'Si confirmo el pedido de 2 SF1692, pago contra entrega, con envío',
    '¿Puedo comprar 2 SF1692 contra entrega, con envío?',
    'No quiero comprar 2 SF1692, contra entrega, con envío',
    'Confirmo el pedido de 2 SF1692 si me dejan pagar contra entrega, con envío',
    'Confirmo el pedido de 2 SF1692, contra entrega, con envío, si tiene disponible',
    'Quiero comprar SF1692 contra entrega, con envío',
    'Quiero comprar 2 caminadoras contra entrega, con envío',
    'Quiero comprar 2 ŠF1692 contra entrega, con envío',
    'Quiero comprar 2 SF1692, con envío',
    'Quiero comprar 2 SF1692, contra entrega',
    'Quiero comprar 2 SF1692 y 1 SF1692, contra entrega, con envío',
    'Quiero comprar 2 SF1692 y 1 sf1692, contra entrega, con envío',
    'Quiero comprar 99 SF1692, contra entrega, con envío',
    'Quiero comprar 0 SF1692, por transferencia, con envío',
    'Quiero comprar 2 SF1692, contra entrega, retiro en tienda',
    'Aquí va el comprobante de SF1692',
    'Confírmame el precio de 2 SF1692, contra entrega, con envío',
    'Confirmo 2 SF1692, contra entrega, con envío. Dirección: Avenida personal',
  ])('does not manufacture a pending order from %s', (message) => {
    expect(parseOrderDraftIntent(message)).toBeNull();
  });
});

const recap = [
  'Te resumo: dos caminadoras, envío a Pavas, con los datos que me pasaste.',
  'Pedido: 2 x SF1692',
  'Pago: contra entrega',
  'Entrega: con envío',
  '¿Confirmás el pedido?',
].join('\n');

describe('confirmation of the immediately preceding order recap', () => {
  it.each(['Sí', 'Confirmo el pedido', 'Sí, correcto', 'Todo correcto.'])(
    'recognizes %s without asking the buyer to repeat the SKU',
    (body) => expect(parseConfirmedOrderRecap(body, recap)).toEqual(expected),
  );
  it.each(['Sí, pero solo una', '¿Sí?', 'No confirmo', 'Sí, si llega hoy', 'Lo estoy pensando'])(
    'does not treat %s as acceptance of the same order',
    (body) => expect(parseConfirmedOrderRecap(body, recap)).toBeNull(),
  );
  it('does not use a quote, incomplete variant or multiple questions', () => {
    expect(parseConfirmedOrderRecap('sí', recap.replace('¿Confirmás el pedido?', '¿Te cotizo?'))).toBeNull();
    expect(parseConfirmedOrderRecap('sí', recap.replace('2 x SF1692', 'dos caminadoras'))).toBeNull();
    expect(parseConfirmedOrderRecap('sí', recap + '\n¿Querés ver otro modelo?')).toBeNull();
    expect(parseConfirmedOrderRecap('sí', null)).toBeNull();
  });
});

function fixture(options: { rawInbound?: string | null; previousRecap?: string; fromAttachment?: boolean; stale?: boolean; dbDraft?: string | null; reject?: boolean } = {}) {
  let reads = 0;
  const query = vi.fn(async (sql: string, _params: unknown[]) => {
    if (sql.includes('from conversations c left join demandas')) {
      reads++;
      return { rows: [{ ...boundary, status: options.stale && reads > 1 ? 'closed' : 'open', demanda_fechada_em: null }] };
    }
    if (sql.includes('from public.messages')) {
      return { rows: options.rawInbound === null ? [] : [{ body: options.rawInbound ?? purchase, previous_recap: options.previousRecap ?? null, source_id: options.fromAttachment ? draftId : inbound, from_attachment: options.fromAttachment ?? false }] };
    }
    if (sql.includes('fn_create_agent_order_draft')) {
      if (options.reject) throw new Error('database exception with confidential internals');
      return { rows: [{ id: options.dbDraft === undefined ? draftId : options.dbDraft }] };
    }
    throw new Error('unexpected query');
  });
  const log = { warn: vi.fn() };
  return {
    query, db: { query } as unknown as Queryable, log: log as unknown as Logger,
  };
}

describe('live worker order draft guard', () => {
  it('calls only the text-authority lookup and restricted draft RPC under the live service boundary', async () => {
    const { db, log, query } = fixture();
    expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, allowed))).toBe(true);
    const reading = query.mock.calls.find(([sql]) => sql.includes('from public.messages'));
    expect(reading?.[0]).toContain("earlier.direction='inbound' and earlier.type='text'");
    expect(reading?.[0]).not.toMatch(/media|receipt/);
    expect(reading?.[1]).toEqual([org, conversation, inbound, contact]);
    expect(query.mock.calls.filter(([sql]) => sql.includes('fn_create_agent_order_draft'))).toEqual([
      [expect.stringContaining('select public.fn_create_agent_order_draft'), [
        org, conversation, agent, inbound, 'cod', 'shipping',
        JSON.stringify([{ sku: 'SF1692', quantity: 2 }]),
      ]],
    ]);
  });

  it('creates one unpaid-draft request from a clear confirmation and a verified prior recap', async () => {
    const { db, log, query } = fixture({ rawInbound: 'Sí', previousRecap: recap });
    expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, allowed))).toBe(true);
    const [readSql] = query.mock.calls.find(([sql]) => sql.includes('from public.messages')) ?? [];
    expect(readSql).toContain("prior.sent_via='ai'");
    expect(readSql).toContain("prior.status in ('sent','delivered','read')");
    expect(readSql).toContain('prior.sent_at,prior.created_at)<(source.sent_at,source.created_at)');
    expect(query.mock.calls.filter(([sql]) => sql.includes('fn_create_agent_order_draft'))).toHaveLength(1);
  });

  it('uses the earlier confirmed buyer text, never the attachment ID or caption', async () => {
    const prepaid = recap.replace('contra entrega', 'pago anticipado');
    const { db, log, query } = fixture({ rawInbound: 'Sí', previousRecap: prepaid, fromAttachment: true });
    expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, allowed))).toBe(true);
    expect(query.mock.calls.filter(([sql]) => sql.includes('fn_create_agent_order_draft'))).toEqual([
      [expect.any(String), [org, conversation, agent, draftId, 'prepaid', 'shipping', JSON.stringify(expected.items)]],
    ]);
  });

  it.each([
    { rawInbound: 'Sí', previousRecap: recap },
    { rawInbound: 'Sí, pero solo una', previousRecap: recap.replace('contra entrega', 'pago anticipado') },
    { rawInbound: purchase, previousRecap: undefined },
  ])('rejects unrelated/changed text or non-prepaid recap on attachment turn: %o', async (fixtureInput) => {
    const { db, log, query } = fixture({ ...fixtureInput, fromAttachment: true });
    expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, allowed))).toBe(false);
    expect(query.mock.calls.some(([sql]) => sql.includes('fn_create_agent_order_draft'))).toBe(false);
  });

  it('writes nothing when disabled, unanswered, or invoked without its job/boundary', async () => {
    const { db, log, query } = fixture();
    expect(await captureOrderDraft(db, log, allowed)).toBe(false);
    expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, { ...allowed, enabled: false }))).toBe(false);
    expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, { ...allowed, acceptedReply: false }))).toBe(false);
    expect(query.mock.calls.every(([sql]) => sql.includes('from conversations c left join demandas'))).toBe(true);
  });

  it.each([{ rawInbound: null }, { rawInbound: 'sí' }, { stale: true }])(
    'does not invoke the RPC for missing/media, ambiguous, or stale inputs: %o',
    async (options) => {
      const { db, log, query } = fixture(options);
      expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, allowed))).toBe(false);
      expect(query.mock.calls.some(([sql]) => sql.includes('fn_create_agent_order_draft'))).toBe(false);
    },
  );

  it('does not let an unrecognized inbound ID or another conversation become the source', async () => {
    const { db, log, query } = fixture();
    for (const change of [{ inboundMessageId: draftId }, { conversationId: draftId }, { tenantId: draftId }]) {
      expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, { ...allowed, ...change }))).toBe(false);
    }
    expect(query.mock.calls.every(([sql]) => sql.includes('from conversations c left join demandas'))).toBe(true);
  });

  it('does not retry the already accepted reply when the DB rejects the draft or is unavailable', async () => {
    for (const options of [{ dbDraft: null }, { reject: true }]) {
      const { db, log } = fixture(options);
      expect(await withServiceJob(db, job, () => captureOrderDraft(db, log, allowed))).toBe(false);
      if (options.reject) expect(log.warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), { error_kind: 'unavailable' });
    }
  });

  it('defaults off without overriding admin preferences on unrelated partial updates', () => {
    expect(agentConfigSchema.parse({}).order_drafts_enabled).toBe(false);
    expect(agentConfigPatchSchema.parse({ aceita_comandos_celular: true })).toEqual({ aceita_comandos_celular: true });
    expect(agentConfigPatchSchema.parse({ order_drafts_enabled: true })).toEqual({ order_drafts_enabled: true });
  });
});
