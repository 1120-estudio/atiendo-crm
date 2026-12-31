// Node-only: shared by Next server routes and standalone tsx workers.
// The node:* dependencies (direct or transitive) prevent client bundling;
// Next's special server-only marker is not loadable by the standalone worker.

import { createHash } from "node:crypto";
import sharp from "sharp";
import { buscarSeguro } from "@/lib/woocommerce/http";
import { abrirWooLive, conexaoWooLive, obterWooLivePorReferencia } from "@/lib/woocommerce/live";
import { createAdminClient } from "@/lib/supabase/admin";
import { farejarTipo, extensaoDe, TAMANHO_MAXIMO_DA_FOTO } from "@/lib/catalogo/fotos";

import type { Queryable } from "../queue/queue";
import type { FotoParaEnvio } from "./fotos-do-produto";
import { solicitaGaleriaAdicional, solicitaReenvioDaMesmaFoto } from "./pedido-de-foto";

const VIDEO_MAX_BYTES = 16_000_000;
type Kind = "image" | "video";
type Input = {
  tenantId: string; conversationId: string; codigo: string;
  jobId?: string; pedidoCliente?: string; kind: Kind;
};
type Resultado = { ok: true; fotos: FotoParaEnvio[]; tinha: number; jaEnviadas: number } |
  { ok: false; code: string; message: string };

/** A claim to attach a video needs a real file, not just a text reply. */
export function afirmaVideoPresente(body: string): boolean {
  const texto = body.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(?:te envio|le envio|te mando|le mando|te adjunto|le adjunto|te comparto|le comparto|adjunto|segue|aqui tienes|aqui tiene|aqui esta|enviei|mandei)\b.{0,65}\bvideo(?:s)?\b/.test(texto) ||
    /\bvideo(?:s)?\s+(?:adjunto|anexo|enviado|enviada)\b/.test(texto);
}

export async function usaCatalogoWooLive(db: Queryable, org: string): Promise<boolean> {
  const { rows } = await db.query<{ catalog_mode: string }>(
    "select catalog_mode from woocommerce_connections where organization_id = $1", [org],
  );
  return rows[0]?.catalog_mode === "live";
}

// Bounded streaming: a website can lie about Content-Length, and arbitrary
// media headers aren't a proof of file type.
export async function lerWooMedia(response: Response, limite: number): Promise<Buffer> {
  if (!response.body) throw new Error("woo_media_empty");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > limite) throw new Error("woo_media_too_large");
      chunks.push(part.value);
    }
  } finally { await reader.cancel(); }
  if (!size) throw new Error("woo_media_empty");
  return Buffer.concat(chunks);
}

export function videoMp4Valido(bytes: Buffer): boolean {
  if (bytes.length < 24 || bytes.toString("ascii", 4, 8) !== "ftyp") return false;
  const box = bytes.readUInt32BE(0);
  if (box < 16 || box > bytes.length) return false;
  // ISO Base Media File / MP4 compatible brands; reject unrelated container
  // formats and strings disguised as a media URL.
  const compat = bytes.subarray(8, box).toString("ascii");
  return /(?:isom|iso2|mp41|mp42|avc1)/.test(compat);
}

async function prepararMidia(url: string, input: Input, deadline: AbortSignal) {
  // The URL comes only from the product retrieved through the org's Woo
  // credentials. No authorization header ever goes to an asset/CDN host.
  const raw = await lerWooMedia(await buscarSeguro(url, undefined, deadline), input.kind === "image" ? TAMANHO_MAXIMO_DA_FOTO : VIDEO_MAX_BYTES);
  const hash = createHash("sha256").update(raw).digest("hex");
  const uuid = `${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20,32)}`;
  let body = raw;
  let mime: string;
  let filename: string;
  if (input.kind === "image") {
    const tipo = farejarTipo(raw);
    if (!tipo) throw new Error("woo_media_invalid_image");
    mime = tipo;
    filename = `catalogo-${uuid}.${extensaoDe(tipo)}`;
    // Reuse the deterministic historical conversation path, not a second
    // catalog copy. JPEG conversion is the same as the legacy photo branch.
    if (tipo === "image/webp") {
      body = await sharp(raw, { limitInputPixels: 25_000_000 }).autoOrient()
        .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer();
      mime = "image/jpeg";
      filename += ".jpg";
    }
    if (body.length > 5_000_000) throw new Error("woo_media_too_large");
  } else {
    if (!videoMp4Valido(raw)) throw new Error("woo_media_invalid_video");
    mime = "video/mp4";
    filename = `woo-video-${uuid}.mp4`;
  }
  return {
    storagePath: `${input.tenantId}/${input.conversationId}/${filename}`,
    catalogProductCode: input.codigo.trim(), mime, body,
  };
}

export async function prepararMidiasWooLive(db: Queryable, input: Input): Promise<Resultado> {
  const connDb = createAdminClient();
  try {
    const connection = await conexaoWooLive(connDb, input.tenantId);
    if (!connection) return { ok: false, code: "catalogo_woocommerce_indisponivel", message: "No se pudo confirmar el catálogo de la tienda." };
    const { get, currency } = await abrirWooLive(connDb, input.tenantId, connection);
    const produto = await obterWooLivePorReferencia(get, currency, input.codigo);
    if (!produto) return { ok: false, code: "produto_nao_encontrado", message: "No se pudo confirmar el código o la variante. Consulta nuevamente la tienda antes de adjuntar." };
    const urls = input.kind === "image" ? produto.fotos : produto.videos;
    const deadline = AbortSignal.timeout(24_000);
    const fotos: FotoParaEnvio[] = [];
    let tinha = 0, jaEnviadas = 0;
    const paths = new Set<string>();
    // Replays exclude the current job (the channel ledger owns idempotency).
    // For videos, don't mistake a request for the same photo as a request to
    // resend an already delivered video.
    const mesmoPedido = input.kind === "image"
      ? solicitaReenvioDaMesmaFoto(input.pedidoCliente ?? "")
      : /\b(?:mismo video|video de nuevo|reenvi(?:a|ar|ame)|manda(?:me)? otra vez el video|mesmo v[ií]deo)\b/i.test(input.pedidoCliente ?? "");
    // Process in source order and stop after a small batch. Limit actual
    // staged objects, not gallery size: conversations own sent attachments.
    const max = input.kind === "image" ? solicitaGaleriaAdicional(input.pedidoCliente ?? "", 1) ? 5 : 2 : 1;
    for (const url of urls) {
      if (fotos.length >= max) break;
      let counted = false;
      try {
        const prepared = await prepararMidia(url, { ...input, codigo: produto.codigo }, deadline);
        if (paths.has(prepared.storagePath)) continue;
        paths.add(prepared.storagePath);
        if (!mesmoPedido) {
          const { rows } = await db.query<{ media_storage_path: string }>(
            `select distinct m.media_storage_path from messages m
              join conversations c on c.id=m.conversation_id and c.organization_id=m.organization_id
              where m.organization_id=$1 and m.conversation_id=$2 and m.direction='outbound'
                and m.type=$3 and m.media_storage_path=$4
                and m.created_at >= coalesce(c.service_started_at, '-infinity'::timestamptz)
                and ($5::uuid is null or not exists (
                  select 1 from send_ledger replay where replay.organization_id=$1
                    and replay.crm_message_id=m.id and replay.job_id=$5::uuid))
                and (m.status in ('sent','delivered','read') or exists (
                  select 1 from send_ledger s where s.organization_id=$1
                    and s.crm_message_id=m.id and s.status in ('accepted','queued')))`,
            [input.tenantId, input.conversationId, input.kind, prepared.storagePath, input.jobId ?? null],
          );
          if (rows.length > 0) { jaEnviadas++; continue; }
        }
        tinha++; counted = true;
        const { error } = await connDb.storage.from("whatsapp-media").upload(prepared.storagePath, prepared.body, {
          contentType: prepared.mime, upsert: false,
        });
        if (error && !/already exists/i.test(error.message) && String((error as { statusCode?: string | number }).statusCode) !== "409") continue;
        fotos.push({ storagePath: prepared.storagePath, catalogProductCode: prepared.catalogProductCode, mime: prepared.mime });
      } catch { if (!counted) tinha++; }
    }
    return { ok: true, fotos, tinha, jaEnviadas };
  } catch {
    return { ok: false, code: "catalogo_woocommerce_indisponivel", message: "No se pudo confirmar el producto o preparar su archivo. No afirmes que se envió y no uses copias antiguas." };
  }
}
