import { randomBytes, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";
import { audit } from "@/lib/audit";
import { ok, fail } from "@/lib/api/wrappers";
import { conexaoSchema } from "@/lib/woocommerce/contrato";
import { catalogModeSchema } from "@/lib/woocommerce/catalog-mode";
import { buscarSeguro, jsonLimitado } from "@/lib/woocommerce/http";

export async function GET() {
  const requestId = randomUUID();
  const a = await requireRole("manager", { requestId }); if (!a.ok) return a.response;
  const { data, error } = await createAdminClient().from("woocommerce_connections")
    .select("id,url,enabled,catalog_mode,preservar_conteudo,page,processed,last_success_at,last_error,next_run_at")
    .eq("organization_id", a.org.orgId).maybeSingle();
  return error ? fail("internal_error", "No se pudo leer la conexión.", 500, { requestId }) : ok(data, { requestId });
}
export async function POST(req: NextRequest) {
  const denied = await requireSupportWrite(); if (denied) return denied;
  const requestId = randomUUID();
  const a = await requireRole("admin", { requestId }); if (!a.ok) return a.response;
  const parsed = conexaoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Revisa la URL y las claves de WooCommerce.", 422, { requestId });
  const db = createAdminClient(); const p = parsed.data;
  const current = await db.from("woocommerce_connections").select("url,catalog_mode,lease_until").eq("organization_id", a.org.orgId).maybeSingle();
  const url = p.url.replace(/\/$/, "");
  if (current.error) return fail("internal_error", "No se pudo leer la conexión.", 500, { requestId });
  if (current.data && current.data.url !== url) return fail("conflict", "Esta empresa ya tiene otra tienda vinculada. Debes revisar los productos antes de cambiarla.", 409, { requestId });
  if (current.data && p.catalog_mode && current.data.catalog_mode !== p.catalog_mode)
    return fail("conflict", "Cambia el modo de la conexión existente antes de reconectar.", 409, { requestId });
  const catalogMode = current.data?.catalog_mode ?? p.catalog_mode ?? "live";
  try {
    const auth = `Basic ${Buffer.from(`${p.consumer_key}:${p.consumer_secret}`).toString("base64")}`;
    await jsonLimitado(await buscarSeguro(`${url}/wp-json/wc/v3/products?per_page=1`, auth, AbortSignal.timeout(15000)));
    const enc = await encryptWebhookSecret(db, JSON.stringify({ consumer_key: p.consumer_key, consumer_secret: p.consumer_secret }));
    const webhookSecret = randomBytes(32).toString("hex");
    const webhookEnc = await encryptWebhookSecret(db, webhookSecret);
    if (!enc || !webhookEnc) return fail("validation_failed", "La instalación necesita habilitar el cifrado de credenciales.", 422, { requestId });
    const values = { url, credentials_enc: enc, webhook_enc: webhookEnc,
      preservar_conteudo: p.preservar_conteudo, enabled: true, next_run_at: new Date().toISOString() };
    // Updating keys must not overwrite a mode change made concurrently by
    // another administrator. On first connect, uniqueness rejects a race.
    const query = current.data
      ? db.from("woocommerce_connections").update(values).eq("organization_id", a.org.orgId)
      : db.from("woocommerce_connections").insert({ ...values, organization_id: a.org.orgId, catalog_mode: catalogMode });
    const { data, error } = await query.select("id,catalog_mode").single();
    if (error) throw new Error("guardar");
    await audit({ organizationId: a.org.orgId, actorUserId: a.user.id, action: "woocommerce.connected", resourceType: "woocommerce_connections", requestId });
    return ok({ catalog_mode: data.catalog_mode, webhook_path: `/api/v1/webhooks/woocommerce/${data.id}`, webhook_secret: webhookSecret }, { requestId });
  } catch { return fail("validation_failed", "No se pudo conectar. Comprueba HTTPS y las claves de lectura.", 422, { requestId }); }
}
export async function PATCH(req: NextRequest) {
  const denied = await requireSupportWrite(); if (denied) return denied;
  const requestId = randomUUID();
  const a = await requireRole("admin", { requestId }); if (!a.ok) return a.response;
  const p = z.object({ enabled: z.boolean().optional(), catalog_mode: catalogModeSchema.optional() }).refine(v => v.enabled !== undefined || v.catalog_mode !== undefined).safeParse(await req.json().catch(() => null));
  if (!p.success) return fail("validation_failed", "Estado inválido.", 422, { requestId });
  const db = createAdminClient();
  // The mode update and sync lease compete on the same row. A running import
  // may finish, but a new claim cannot start after the mode has changed.
  let query = db.from("woocommerce_connections").update({ ...p.data, next_run_at: new Date().toISOString() }).eq("organization_id", a.org.orgId);
  if (p.data.catalog_mode) query = query.or(`lease_until.is.null,lease_until.lt.${new Date().toISOString()}`);
  const { data, error } = await query.select("catalog_mode,enabled").maybeSingle();
  if (error) return fail("internal_error", "No se pudo cambiar la conexión.", 500, { requestId });
  if (!data) return fail("conflict", "No existe conexión o todavía hay una sincronización en curso.", 409, { requestId });
  await audit({ organizationId: a.org.orgId, actorUserId: a.user.id, action: "woocommerce.state_changed", resourceType: "woocommerce_connections", requestId });
  return ok(data, { requestId });
}
