import type { Queryable } from "@/lib/agent-engine/queue/queue";
import { createAdminClient } from "@/lib/supabase/admin";
import { BUCKET_ARQUIVOS_COMERCIAIS, caminhoArquivo, mimeArquivoValido, solicitaDadosPagamento, type CategoriaArquivo } from "./contrato";

export interface ArquivoParaEnvio {
  storagePath: string;
  mime: string;
  commercialAssetId: string;
}
type Copiar = (origem: string, destino: string) => Promise<boolean>;
export type ResultadoArquivo = { ok: true; media: ArquivoParaEnvio } |
  { ok: false; code: "arquivo_nao_aprovado" | "arquivo_pagamento_sem_pedido" | "arquivo_indisponivel"; message: string };

export function copiarArquivoParaConversa(log: { warn: (msg: string, fields?: Record<string, unknown>) => void }): Copiar {
  return async (origem, destino) => {
    try {
      const { error } = await createAdminClient().storage.from(BUCKET_ARQUIVOS_COMERCIAIS).copy(origem, destino, { destinationBucket: "whatsapp-media" });
      if (!error || String((error as { statusCode?: string | number }).statusCode) === "409" || /already exists/i.test(error.message)) return true;
      log.warn("arquivo comercial não copiado para a conversa", { detalhe: error.message.slice(0, 120) });
    } catch {
      log.warn("arquivo comercial indisponível no Storage");
    }
    return false;
  };
}

export async function prepararArquivoComercial(
  db: Queryable, copiar: Copiar,
  input: { tenantId: string; conversationId: string; id: string; pedidoCliente: string },
): Promise<ResultadoArquivo> {
  const { rows } = await db.query<{ nome_arquivo: string; mime: string; categoria: CategoriaArquivo }>(
    "select nome_arquivo,mime,categoria from commercial_assets where organization_id=$1 and id=$2 and ativo",
    [input.tenantId, input.id],
  );
  const row = rows[0];
  if (!row || !mimeArquivoValido(row.mime)) {
    return { ok: false, code: "arquivo_nao_aprovado", message: "Arquivo inexistente ou desativado nesta empresa. Consulte os arquivos comerciais; não afirme que enviou." };
  }
  if (row.categoria === "pagamento" && !solicitaDadosPagamento(input.pedidoCliente)) {
    return { ok: false, code: "arquivo_pagamento_sem_pedido", message: "Só envie o arquivo de pagamento se o cliente pedir dados de pagamento no pedido atual." };
  }
  const origem = caminhoArquivo(input.tenantId, input.id, row.nome_arquivo, row.mime);
  if (!origem) return { ok: false, code: "arquivo_indisponivel", message: "O arquivo não pôde ser localizado. Não afirme envio." };
  // Reuse an immutable private conversation copy for replay. This keeps LGPD
  // and the existing media retention independent of the organization's library.
  const storagePath = `${input.tenantId}/${input.conversationId}/arquivo-${input.id}-${row.nome_arquivo}`;
  if (!(await copiar(origem, storagePath))) return { ok: false, code: "arquivo_indisponivel", message: "Não foi possível preparar o arquivo. Não afirme que enviou." };
  return { ok: true, media: { storagePath, mime: row.mime, commercialAssetId: input.id } };
}

/** A autorização pode ser revogada durante a espera de pacing. Releia imediatamente
 * antes do adapter, sem aceitar URL, organização ou nome vindo do modelo. */
export async function arquivoContinuaAprovado(
  db: Queryable, tenantId: string, conversationId: string, media: ArquivoParaEnvio,
): Promise<boolean> {
  const { rows } = await db.query<{ nome_arquivo: string; mime: string }>(
    "select nome_arquivo,mime from commercial_assets where organization_id=$1 and id=$2 and ativo",
    [tenantId, media.commercialAssetId],
  );
  const row = rows[0];
  return Boolean(row && mimeArquivoValido(row.mime) && row.mime === media.mime &&
    caminhoArquivo(tenantId, media.commercialAssetId, row.nome_arquivo, row.mime) &&
    media.storagePath === `${tenantId}/${conversationId}/arquivo-${media.commercialAssetId}-${row.nome_arquivo}`);
}
