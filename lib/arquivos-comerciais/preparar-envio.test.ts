import { describe, expect, it, vi } from "vitest";
import type { Queryable } from "@/lib/agent-engine/queue/queue";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
import { arquivoContinuaAprovado, prepararArquivoComercial } from "./preparar-envio";

const org = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const cid = "44444444-4444-4444-8444-444444444444";
const row = { nome_arquivo: "catalogo.pdf", mime: "application/pdf", categoria: "catalogo" };
function fakeDb(result: unknown[]) {
  const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: result }));
  return { db: { query } as unknown as Queryable, query };
}
describe("preparar envio — posse e aprovação", () => {
  it("copia só o arquivo aprovado da própria empresa para a conversa", async () => {
    const { db, query } = fakeDb([row]);
    const copy = vi.fn(async () => true);
    const r = await prepararArquivoComercial(db,copy,{ tenantId:org, conversationId:cid, id, pedidoCliente:"catálogo" });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("organization_id=$1 and id=$2 and ativo"),[org,id]);
    expect(copy).toHaveBeenCalledWith(`${org}/${id}/catalogo.pdf`, `${org}/${cid}/arquivo-${id}-catalogo.pdf`);
    expect(r).toEqual({ ok:true, media:{ storagePath:`${org}/${cid}/arquivo-${id}-catalogo.pdf`,mime:"application/pdf",commercialAssetId:id } });
  });
  it("recusa inexistente, outro tenant, desativado antes de copiar", async () => {
    const { db,query } = fakeDb([]);
    const copy = vi.fn(async () => true);
    expect(await prepararArquivoComercial(db,copy,{ tenantId:other,conversationId:cid,id,pedidoCliente:"catálogo" })).toMatchObject({ ok:false,code:"arquivo_nao_aprovado" });
    expect(query).toHaveBeenCalledWith(expect.any(String),[other,id]);
    expect(copy).not.toHaveBeenCalled();
  });
  it("QR só se prepara com pedido de pagamento; não degrada para falso texto", async () => {
    const { db }=fakeDb([{ nome_arquivo:"qr.png",mime:"image/png",categoria:"pagamento" }]);
    const copy = vi.fn(async () => false);
    expect(await prepararArquivoComercial(db,copy,{ tenantId:org,conversationId:cid,id,pedidoCliente:"Ya hice el pago" })).toMatchObject({ok:false,code:"arquivo_pagamento_sem_pedido"});
    expect(copy).not.toHaveBeenCalled();
    expect(await prepararArquivoComercial(db,copy,{ tenantId:org,conversationId:cid,id,pedidoCliente:"Enviame QR para pagar" })).toMatchObject({ok:false,code:"arquivo_indisponivel"});
  });
  it("revalida arquivo ativo imediatamente antes de enviar, compara caminho e MIME", async () => {
    const { db }=fakeDb([row]);
    const media = { commercialAssetId:id,mime:"application/pdf",storagePath:`${org}/${cid}/arquivo-${id}-catalogo.pdf` };
    expect(await arquivoContinuaAprovado(db,org,cid,media)).toBe(true);
    expect(await arquivoContinuaAprovado(db,other,cid,media)).toBe(false);
    expect(await arquivoContinuaAprovado(fakeDb([]).db,org,cid,media)).toBe(false);
  });
});
