import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  BUCKET_ARQUIVOS_COMERCIAIS, COLUNAS_ARQUIVO, METADADOS_ARQUIVO,
  TAMANHO_MAXIMO_ARQUIVO, caminhoArquivo, farejarArquivo, limiteArquivo, nomeSeguro,
} from "@/lib/arquivos-comerciais/contrato";

import { lerMultipartLimitado } from "@/lib/arquivos-comerciais/multipart";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "commercial_assets" });
  if (!authz.ok) return authz.response;
  const { data, error } = await createAdminClient().from("commercial_assets").select(COLUNAS_ARQUIVO)
    .eq("organization_id", authz.org.orgId).order("created_at", { ascending: false }).limit(500);
  if (error) return fail("internal_error", "Não foi possível carregar a biblioteca.", 500, { requestId });
  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "commercial_assets" });
  if (!authz.ok) return authz.response;
  const t = (s: string) => traduzir(s, authz.user.idioma);
  const org = authz.org.orgId;
  const parsed = await lerMultipartLimitado(req, TAMANHO_MAXIMO_ARQUIVO + 262_144);
  if (!parsed.ok) {
    return parsed.reason === "too_large"
      ? fail("payload_too_large", t("Arquivo acima de 50MB."), 413, { requestId })
      : fail("validation_failed", t("Selecione um arquivo e preencha os dados."), 422, { requestId });
  }
  const form = parsed.form;
  const file = form.get("file");
  const meta = METADADOS_ARQUIVO.safeParse({
    titulo: form?.get("titulo"), descricao: form?.get("descricao") ?? "", categoria: form?.get("categoria"),
  });
  if (!(file instanceof File) || !meta.success || file.size <= 0) {
    return fail("validation_failed", t("Selecione um arquivo e preencha os dados."), 422, { requestId });
  }
  if (file.size > TAMANHO_MAXIMO_ARQUIVO) {
    return fail("payload_too_large", t("Arquivo acima de 50MB."), 413, { requestId });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = farejarArquivo(bytes, file.name);
  if (!mime || (meta.data.categoria === "pagamento" && !mime.startsWith("image/"))) {
    return fail("unsupported_media_type", t("Formato não suportado. Para pagamento, envie uma imagem JPG ou PNG."), 415, { requestId });
  }
  if (file.size > limiteArquivo(mime)) {
    return fail("payload_too_large", t("O arquivo excede o limite permitido para este formato."), 413, { requestId });
  }
  const admin = createAdminClient();
  // Keep search and list complete for this small library; bound storage abuse.
  const { count, error: countErr } = await admin.from("commercial_assets").select("id", { count: "exact", head: true }).eq("organization_id", org);
  if (countErr || count === null) return fail("internal_error", "Não foi possível verificar a biblioteca.", 500, { requestId });
  if (count >= 500) return fail("conflict", "A biblioteca permite até 500 arquivos por empresa.", 409, { requestId });
  const id = randomUUID();
  const nome = nomeSeguro(file.name, mime);
  const path = caminhoArquivo(org, id, nome, mime);
  if (!path) return fail("internal_error", "Não foi possível preparar o arquivo.", 500, { requestId });
  const bucket = admin.storage.from(BUCKET_ARQUIVOS_COMERCIAIS);
  const { error: uploadError } = await bucket.upload(path, bytes, { contentType: mime, upsert: false });
  if (uploadError) return fail("internal_error", "Não foi possível salvar o arquivo.", 500, { requestId });
  const { data, error } = await admin.from("commercial_assets").insert({
    ...meta.data, id, organization_id: org, mime, nome_arquivo: nome, size_bytes: file.size, ativo: false,
  }).select(COLUNAS_ARQUIVO).single();
  if (error || !data) {
    await bucket.remove([path]);
    return fail("internal_error", "Não foi possível registrar o arquivo.", 500, { requestId });
  }
  await audit({ organizationId: org, actorUserId: authz.user.id, action: "commercial_asset.created",
    resourceType: "commercial_assets", resourceId: id, requestId });
  return ok(data, { requestId });
}
