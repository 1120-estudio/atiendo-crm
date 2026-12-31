// Node-only: shared by Next server routes and standalone tsx workers.
// The node:* dependencies (direct or transitive) prevent client bundling;
// Next's special server-only marker is not loadable by the standalone worker.

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { buscarComRelaxamento } from "@/lib/catalogo/busca";
import { formatPrecoDoCatalogo } from "@/lib/catalogo/preco";
import { buscarSeguro, jsonLimitado } from "./http";
import { mapearProduto, produtoWooSchema, type ProdutoWoo } from "./contrato";
import { catalogModeSchema } from "./catalog-mode";
export type { CatalogMode } from "./catalog-mode";


// Unlike the import mapper, live decisions require the fields that establish
// availability to be PRESENT. A partial API response isn't an in-stock item.
const produtoLiveSchema = produtoWooSchema.extend({
  status: z.string(),
  type: z.string().optional(),
  stock_status: z.string(),
  manage_stock: z.union([z.boolean(), z.literal("parent")]),
  purchasable: z.boolean(),
  price: z.string(),
});
type ProdutoLive = z.infer<typeof produtoLiveSchema>;
const credSchema = z.object({ consumer_key: z.string().regex(/^ck_[a-f0-9]{40}$/), consumer_secret: z.string().regex(/^cs_[a-f0-9]{40}$/) });
const conexaoLiveSchema = z.object({ url: z.string().url(), enabled: z.boolean(), catalog_mode: catalogModeSchema, credentials_enc: z.string() });
type ConexaoLive = z.infer<typeof conexaoLiveSchema>;
const imageSchema = z.object({ id: z.number(), src: z.string().url(), alt: z.string().optional() });
const MAX_VARIANTS = 100;
const MAX_PARENTS = 8;
const MAX_MEDIA_PER_PRODUCT = 20;
const deadlineMs = 24_000;

// This lookup always uses a trusted organizationId and the server's credentials.
// No key, URL or mode can be chosen by the model.
export async function conexaoWooLive(db: SupabaseClient, org: string): Promise<ConexaoLive | null> {
  const { data, error } = await db.from("woocommerce_connections")
    .select("url,enabled,catalog_mode,credentials_enc")
    .eq("organization_id", org).maybeSingle();
  if (error) throw new Error("woocommerce_connection_unavailable");
  if (!data) return null;
  const con = conexaoLiveSchema.parse(data);
  return con.catalog_mode === "live" ? con : null;
}

export type WooGet = (path: string) => Promise<unknown>;
export async function abrirWooLive(db: SupabaseClient, org: string, con: ConexaoLive): Promise<{ get: WooGet; currency: string }> {
  if (!con.enabled) throw new Error("woocommerce_paused");
  const secret = await decryptWebhookSecret(db, con.credentials_enc);
  if (!secret) throw new Error("woocommerce_credentials_unavailable");
  const cred = credSchema.parse(JSON.parse(secret));
  const authorization = `Basic ${Buffer.from(`${cred.consumer_key}:${cred.consumer_secret}`).toString("base64")}`;
  const base = new URL(con.url);
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) throw new Error("woocommerce_invalid_url");
  const deadline = AbortSignal.timeout(deadlineMs);
  const get = async (path: string): Promise<unknown> => {
    deadline.throwIfAborted();
    // All paths are constructed server-side with a fixed prefix.
    return jsonLimitado(await buscarSeguro(`${base.href.replace(/\/$/, "")}/wp-json/wc/v3/${path}`, authorization, deadline));
  };
  const { data: orgRow, error } = await db.from("organizations").select("currency").eq("id", org).single();
  if (error || !orgRow?.currency) throw new Error("woocommerce_currency_unavailable");
  const settings = z.array(z.object({ id: z.string(), value: z.unknown() })).parse(await get("settings/general"));
  if (settings.find(s => s.id === "woocommerce_currency")?.value !== orgRow.currency) throw new Error("woocommerce_currency_mismatch");
  return { get, currency: orgRow.currency };
}

function toHttps(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048 || !URL.canParse(value)) return null;
  const u = new URL(value);
  // Credentials embedded in the URL are forbidden; shop assets may have cachebuster query parameters.
  return u.protocol === "https:" && !u.username && !u.password && !u.hash ? u.href : null;
}

/** Woo core has no standardized video field. Recognize direct MP4 in explicit
 * product-video fields and in HTML video/source tags, not arbitrary metadata. */
export function videosWoo(p: Pick<ProdutoWoo, "description" | "short_description"> & Record<string, unknown>): string[] {
  const candidates: unknown[] = [p.video, p.video_url, p.videos, p.product_video, p.product_video_url];
  const metaKeys = new Set(["video", "video_url", "product_video", "product_video_url", "_product_video", "_product_video_url", "_video_url", "woo_product_video", "_woo_product_video"]);
  if (Array.isArray(p.meta_data)) {
    for (const m of p.meta_data) {
      if (m && typeof m === "object" && metaKeys.has(String(m.key))) candidates.push(m.value);
    }
  }
  for (const html of [p.description, p.short_description]) {
    // Only video tags and source children have the semantics of product video.
    for (const m of html.matchAll(/<video\b[^>]*>[\s\S]{0,8000}?<\/video\s*>|<video\b[^>]*\/?\s*>/gi)) {
      for (const src of m[0].matchAll(/<(?:video|source)\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
        candidates.push(src[1] ?? src[2]);
      }
    }
  }
  const expanded = candidates.flatMap(v => Array.isArray(v) ? v : [v]);
  const confirmed = expanded.map(v => {
    if (v && typeof v === "object") {
      const item = v as Record<string, unknown>;
      v = item.url ?? item.src;
    }
    const url = toHttps(v);
    return url && new URL(url).pathname.toLowerCase().endsWith(".mp4") ? url : null;
  });
  return [...new Set(confirmed.filter((v): v is string => !!v))].slice(0, MAX_MEDIA_PER_PRODUCT);
}

export interface ProdutoLivePreparado {
  codigo: string;
  sku: string;
  parentSku?: string;
  nome: string;
  descricao: string;
  categoria: string;
  preco_cents: number;
  moeda: string;
  controla_estoque: boolean;
  quantidade: number;
  woo_disponivel: boolean;
  fotos: string[];
  videos: string[];
}

function prepararProduto(p: ProdutoLive, currency: string, parent?: ProdutoLive): ProdutoLivePreparado | null {
  if (p.status !== "publish" || (parent && parent.status !== "publish") ||
      p.catalog_visibility === "hidden" || parent?.catalog_visibility === "hidden") return null;
  if (p.price === "" || !/^\d+(\.\d{1,2})?$/.test(p.price)) return null;
  if (!parent && p.type !== "simple") return null;
  // A variable parent is not itself purchasable. Resolve each individual variant.
  const estoqueDoPai = p.manage_stock === "parent";
  if (estoqueDoPai && (!parent || typeof parent.manage_stock !== "boolean")) return null;
  const controle = estoqueDoPai ? parent!.manage_stock === true : p.manage_stock === true;
  const quantidade = estoqueDoPai ? parent!.stock_quantity : p.stock_quantity;
  const map = mapearProduto({ ...p, manage_stock: controle, stock_quantity: quantidade } as ProdutoWoo, currency, parent as ProdutoWoo | undefined);
  const image = imageSchema.safeParse(p.image);
  const images = p.images.length ? p.images : image.success ? [image.data] : [];
  const fotos = [...new Set(images.map(i => toHttps(i.src)).filter((u): u is string => !!u))].slice(0, MAX_MEDIA_PER_PRODUCT);
  // Never attach a different colour/size's gallery to a variant that has no
  // own image. Similarly, never invent a variant video from another variant.
  return {
    codigo: parent ? `WOO-${parent.id}-V${p.id}` : `WOO-${p.id}`,
    sku: p.sku.trim(), ...(parent?.sku.trim() ? { parentSku: parent.sku.trim() } : {}), nome: map.nome, descricao: map.descricao, categoria: map.categoria,
    preco_cents: map.preco_cents, moeda: currency, controla_estoque: controle,
    quantidade: map.quantidade,
    woo_disponivel: map.woo_disponivel && p.purchasable && parent?.stock_status !== "outofstock" &&
      (!controle || (typeof quantidade === "number" && quantidade > 0)),
    fotos, videos: videosWoo(p as ProdutoWoo),
  };
}
export function codigoWooLive(codigo: string): { id: number; variant?: number } | null {
  const m = /^WOO-([1-9]\d{0,11})(?:-V([1-9]\d{0,11}))?$/.exec(codigo.trim());
  if (!m) return null;
  return { id: Number(m[1]), ...(m[2] ? { variant: Number(m[2]) } : {}) };
}
export async function obterWooLive(get: WooGet, currency: string, codigo: string): Promise<ProdutoLivePreparado | null> {
  const ref = codigoWooLive(codigo);
  if (!ref) return null;
  const parent = produtoLiveSchema.parse(await get(`products/${ref.id}`));
  if (parent.id !== ref.id || parent.status !== "publish") return null;
  if (!ref.variant) return prepararProduto(parent, currency);
  if (parent.type !== "variable") return null;
  const variant = produtoLiveSchema.parse(await get(`products/${ref.id}/variations/${ref.variant}`));
  if (variant.id !== ref.variant || (variant.parent_id !== undefined && variant.parent_id !== ref.id)) return null;
  return prepararProduto(variant, currency, parent);
}

/** Exact, shop-scoped SKU (or canonical reference) for operators and quote
 * commands. Ambiguity, variable parent without a unique alternative and
 * unsupported references return null: the caller must request the variant. */
export async function obterWooLivePorReferencia(get: WooGet, currency: string, code: string): Promise<ProdutoLivePreparado | null> {
  if (codigoWooLive(code)) return obterWooLive(get, currency, code);
  const sku = code.trim();
  if (!sku || sku.length > 100) return null;
  const args = new URLSearchParams({ sku, status: "publish", per_page: "20" });
  const rows = z.array(produtoLiveSchema).parse(await get(`products?${args}`))
    .filter(p => p.sku.trim().toLowerCase() === sku.toLowerCase());
  const distinct = [...new Map(rows.map(p => [p.id, p])).values()];
  if (distinct.length !== 1) return null;
  const p = distinct[0]!;
  if (p.type === "simple") return obterWooLive(get, currency, `WOO-${p.id}`);
  if (p.type === "variation" && typeof p.parent_id === "number" && p.parent_id > 0)
    return obterWooLive(get, currency, `WOO-${p.parent_id}-V${p.id}`);
  // Never silently choose one size/colour when the SKU names a variable parent.
  return null;
}

/** Search the shop's live endpoint, never catalog_products. This is a bounded,
 * targeted search (not a complete scan); an empty result cannot prove absence. */
export async function procurarWooLive(get: WooGet, currency: string, input: { termo: string; limite: number; somente_disponiveis: boolean }) {
  const termo = input.termo.trim().slice(0, 180);
  const ref = codigoWooLive(termo);
  const found: ProdutoLivePreparado[] = [];
  if (ref) {
    const p = await obterWooLive(get, currency, termo);
    if (p) found.push(p);
  } else {
    const list = z.array(produtoLiveSchema);
    const query = (args: Record<string, string>) => get(`products?${new URLSearchParams({ per_page: "40", status: "publish", ...args })}`).then(v => list.parse(v));
    const tasks = [query({ search: termo })];
    // Exact retail SKU lookup, not fuzzy model-generated IDs.
    if (/^[a-z0-9][a-z0-9_-]{1,60}$/i.test(termo) && /\d/.test(termo)) tasks.push(query({ sku: termo }));
    // Woo search doesn't guarantee category names. Try an explicitly matched category.
    const categorias = z.array(z.object({ id: z.number().int().positive(), name: z.string() }));
    const categoryTask = get(`products/categories?${new URLSearchParams({ search: termo, per_page: "5" })}`)
      .then(raw => categorias.parse(raw))
      .then(rows => Promise.all(rows.slice(0, 2).map(row => query({ category: String(row.id) }))))
      .then(rows => rows.flat()).catch(() => []);
    const searchResults = await Promise.all([...tasks, categoryTask]);
    // Fallback to a significant token if the full phrase had no hits.
    if (!searchResults.some(r => r.length > 0)) {
      const token = termo.split(/\s+/).filter(w => w.length >= 4).sort((a, b) => b.length - a.length)[0];
      if (token && token !== termo) searchResults.push(await query({ search: token }));
    }
    const results = [...new Map(searchResults.flat().map(p => [p.id, p])).values()];
    // Resolve a bounded set of matching parent candidates. Do not let a
    // large remote category multiply into hundreds of variation API calls.
    const rankedParents = buscarComRelaxamento(results.map(p => ({
      ...p, nome: p.name, codigo: p.sku, categoria: p.categories.map(c => c.name).join(", "),
    })), termo).achados.map(a => a.produto);
    const exact = results.filter(p => p.sku.trim().toLowerCase() === termo.toLowerCase());
    const parents = [...new Map([...exact, ...rankedParents].map(p => [p.id, p])).values()];
    for (const raw of parents.filter(p => p.type === "simple")) {
      const prepared = prepararProduto(raw, currency);
      if (prepared) found.push(prepared);
    }
    const variable = parents.filter(p => p.type === "variable").slice(0, MAX_PARENTS);
    await Promise.all(variable.map(async p => {
      const variants = list.parse(await get(`products/${p.id}/variations?per_page=${MAX_VARIANTS}&status=publish`));
      for (const variant of variants) {
        if (variant.parent_id !== undefined && variant.parent_id !== p.id) continue;
        const prepared = prepararProduto(variant, currency, p);
        if (prepared) found.push(prepared);
      }
    }));
    // The Woo product controller may include a variation in exact SKU search.
    for (const p of exact.filter(p => p.type === "variation" && typeof p.parent_id === "number" && p.parent_id > 0)) {
      const resolved = await obterWooLive(get, currency, `WOO-${p.parent_id}-V${p.id}`);
      if (resolved) found.push(resolved);
    }
  }
  const unique = [...new Map(found.map(p => [p.codigo, p])).values()];
  const result = buscarComRelaxamento(unique.map(p => ({ ...p, referencia: p.codigo, codigo: p.sku || p.codigo, marca: p.parentSku })), termo);
  const ranked = ref ? unique.map(produto => ({ produto, nota: 1 })) : result.achados
    .map(({ produto, nota }) => ({ produto: { ...produto, codigo: produto.referencia }, nota }));
  // Never assert that a missing capacity or variant is unavailable across shop:
  // targeted search did not inspect every possible product.
  const disponiveis = ranked.filter(a => !input.somente_disponiveis || a.produto.woo_disponivel);
  const topo = disponiveis.slice(0, input.limite);
  const empate = topo.length > 1 && topo[0]!.nota === topo[1]!.nota;
  const mensagem = (result.ignorados.length && !ref ? `Se omitieron atributos numéricos: ${result.ignorados.join(", ")}. Si identifican el modelo, no cotices las alternativas como el artículo solicitado; confirma primero. ` : "") + "Consulta en vivo, no exhaustiva. Confirma el modelo, la variante y el SKU solicitado antes de cotizar. Si faltó una coincidencia exacta, pide el código o confirma con el equipo; no afirmes que toda la tienda carece del producto.";
  if (topo.length === 0) return { fonte: "woocommerce_live", produtos: [], motivo: "varredura_parcial", mensagem };
  return {
    fonte: "woocommerce_live", empate, mensagem, ...(result.ignorados.length && !ref ? { numeros_ignorados: result.ignorados } : {}),
    produtos: topo.map(({ produto }) => ({
      codigo: produto.codigo, sku: produto.sku, nome: produto.nome, descricao: produto.descricao,
      categoria: produto.categoria, preco: formatPrecoDoCatalogo(produto.preco_cents, produto.moeda),
      preco_cents: produto.preco_cents, moeda: produto.moeda, disponivel: produto.woo_disponivel,
      ...(produto.fotos.length ? { fotos: produto.fotos.length } : {}),
      ...(produto.videos.length ? { videos: produto.videos.length } : {}),
    })),
  };
}

export const erroWooLive = () => ({
  fonte: "woocommerce_live", produtos: [], motivo: "woocommerce_indisponivel",
  mensagem: "No se pudo confirmar el catálogo en vivo. No uses precios ni existencias anteriores, no afirmes que el artículo se agotó y confirma con el equipo.",
});
