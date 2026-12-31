import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { BUCKET_ARQUIVOS_COMERCIAIS, COLUNAS_ARQUIVO, METADADOS_ARQUIVO, caminhoArquivo } from "@/lib/arquivos-comerciais/contrato";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
type Params = { params: Promise<{ id: string }> };
const Edicao = z.object({
  titulo: METADADOS_ARQUIVO.shape.titulo.optional(),
  descricao: z.string().trim().max(600).optional(),
  categoria: METADADOS_ARQUIVO.shape.categoria.optional(),
  ativo: z.boolean().optional(),
}).strict();
async function getId(params: Params["params"]) {
  return z.uuid().safeParse((await params).id);
}

/** Download only after the same manager/organization check, never a public URL. */
export async function GET(_req: NextRequest, { params }: Params): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "commercial_assets" });
  if (!authz.ok) return authz.response;
  const id = await getId(params);
  if (!id.success) return fail("validation_failed", "ID inválido.", 422, { requestId });
  const org = authz.org.orgId;
  const admin = createAdminClient();
  const { data, error } = await admin.from("commercial_assets").select("nome_arquivo,mime")
    .eq("organization_id", org).eq("id", id.data).maybeSingle();
  if (error) return fail("internal_error", "Não foi possível consultar o arquivo.", 500, { requestId });
  if (!data) return fail("not_found", "Arquivo não encontrado.", 404, { requestId });
  const path = caminhoArquivo(org, id.data, data.nome_arquivo, data.mime);
  if (!path) return fail("not_found", "Arquivo não encontrado.", 404, { requestId });
  const { data: blob, error: downloadError } = await admin.storage.from(BUCKET_ARQUIVOS_COMERCIAIS).download(path);
  if (downloadError || !blob) return fail("not_found", "Arquivo indisponível.", 404, { requestId });
  return new Response(blob, { headers: {
    "Content-Type": data.mime,
    "Content-Disposition": `attachment; filename="${data.nome_arquivo}"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "X-Request-Id": requestId,
  } });
}

export async function PATCH(req: NextRequest, { params }: Params): Promise<Response> {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "commercial_assets" });
  if (!authz.ok) return authz.response;
  const id = await getId(params);
  const patch = Edicao.safeParse(await req.json().catch(() => null));
  if (!id.success || !patch.success || !Object.keys(patch.data).length) return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  const org = authz.org.orgId;
  const admin = createAdminClient();
  const { data: anterior, error: readError } = await admin.from("commercial_assets")
    .select("mime,categoria,ativo").eq("organization_id", org).eq("id", id.data).maybeSingle();
  if (readError) return fail("internal_error", "Não foi possível consultar o arquivo.", 500, { requestId });
  if (!anterior) return fail("not_found", "Arquivo não encontrado.", 404, { requestId });
  if ((patch.data.categoria ?? anterior.categoria) === "pagamento" && !anterior.mime.startsWith("image/"))
    return fail("validation_failed", "Os arquivos de pagamento devem ser JPG ou PNG.", 422, { requestId });
  // Metadata changes require a fresh explicit approval; activation is a separate action.
  const mudanca = "titulo" in patch.data || "descricao" in patch.data || "categoria" in patch.data;
  const actual = mudanca ? { ...patch.data, ativo: false } : patch.data;
  const { data, error } = await admin.from("commercial_assets").update(actual)
    .eq("organization_id", org).eq("id", id.data).select(COLUNAS_ARQUIVO).maybeSingle();
  if (error || !data) return fail("internal_error", "Não foi possível atualizar o arquivo.", 500, { requestId });
  const assetId = id.data; // Zod UUID validated above.
  await audit({ organizationId: org, actorUserId: authz.user.id, action: "commercial_asset.updated",
    resourceType: "commercial_assets", resourceId: assetId, requestId });
  return ok(data, { requestId });
}

export async function DELETE(_req: NextRequest, { params }: Params): Promise<Response> {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "commercial_assets" });
  if (!authz.ok) return authz.response;
  const id = await getId(params);
  if (!id.success) return fail("validation_failed", "ID inválido.", 422, { requestId });
  const org = authz.org.orgId;
  const admin = createAdminClient();
  // Delete metadata first; fail closed even if the object cleanup fails. Conversation
  // copies are intentionally retained according to the existing media policy.
  const { data, error } = await admin.from("commercial_assets").delete()
    .eq("organization_id", org).eq("id", id.data).select("nome_arquivo,mime").maybeSingle();
  if (error) return fail("internal_error", "Não foi possível excluir o arquivo.", 500, { requestId });
  if (!data) return fail("not_found", "Arquivo não encontrado.", 404, { requestId });
  const path = caminhoArquivo(org, id.data, data.nome_arquivo, data.mime);
  if (path) {
    const { error: storageError } = await admin.storage.from(BUCKET_ARQUIVOS_COMERCIAIS).remove([path]);
    if (storageError) logger.warn("commercial asset storage removal failed", { requestId });
  }
  const assetId = id.data; // Zod UUID validated above.
  await audit({ organizationId: org, actorUserId: authz.user.id, action: "commercial_asset.deleted",
    resourceType: "commercial_assets", resourceId: assetId, requestId });
  return ok({ id: id.data }, { requestId });
}
