// Node-only: shared by Next server routes and standalone tsx workers.
// The node:* dependencies (direct or transitive) prevent client bundling;
// Next's special server-only marker is not loadable by the standalone worker.

import { createAdminClient } from "@/lib/supabase/admin";
import { abrirWooLive, conexaoWooLive, obterWooLivePorReferencia } from "@/lib/woocommerce/live";

type RequestedItem = { sku: string; quantity: number };

export class LiveRetailProductError extends Error {}

async function open(org: string) {
  const admin = createAdminClient();
  const connection = await conexaoWooLive(admin, org);
  if (!connection) return null;
  const shop = await abrirWooLive(admin, org, connection);
  if (shop.currency !== "CRC") throw new LiveRetailProductError("invalid_product");
  return { admin, ...shop };
}

/** Called only after the route authorizes the active tenant. No local catalogue fallback in live mode. */
export async function lookupLiveRetailProduct(org: string, reference: string) {
  const shop = await open(org);
  if (!shop) return { live: false as const };
  const product = await obterWooLivePorReferencia(shop.get, shop.currency, reference);
  if (!product || !product.woo_disponivel || product.preco_cents < 1 ||
      product.preco_cents > 1_000_000_000 ||
      (product.controla_estoque && product.quantidade < 1)) {
    return { live: true as const, product: null };
  }
  return { live: true as const, product: {
    sku: product.codigo, name: product.nome, unit_cents: product.preco_cents,
  } };
}

/**
 * The authenticated order RPC has already checked the user's access to the
 * conversation and requested a live quote. Only the server can write this
 * one-use snapshot; browser/AI prices are never accepted. The RPC binds the
 * quote to the same tenant, actor, request and raw lines, then consumes it.
 */
export async function prepareLiveRetailQuote(
  org: string, actor: string, request: string, items: RequestedItem[],
) {
  const shop = await open(org);
  if (!shop) throw new Error("live_connection_changed");
  if (items.length < 1 || items.length > 20) throw new LiveRetailProductError("invalid_product");
  const seen = new Set<string>();
  const priced: Array<{ sku: string; name: string; quantity: number; unit_cents: number; woo_reference: string }> = [];
  for (let offset = 0; offset < items.length; offset += 4) {
    const batch = items.slice(offset, offset + 4);
    const products = await Promise.all(batch.map(item =>
      obterWooLivePorReferencia(shop.get, shop.currency, item.sku)));
    for (const [index, product] of products.entries()) {
      const item = batch[index]!;
      if (!product || !product.woo_disponivel || product.preco_cents < 1 ||
          product.preco_cents > 1_000_000_000 ||
          !Number.isSafeInteger(product.preco_cents) ||
          !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100 ||
          (product.controla_estoque && product.quantidade < item.quantity)) {
        throw new LiveRetailProductError("invalid_product");
      }
      if (seen.has(product.codigo)) throw new LiveRetailProductError("duplicate_product");
      seen.add(product.codigo);
      priced.push({
        sku: product.sku || product.codigo, name: product.nome, quantity: item.quantity,
        unit_cents: product.preco_cents, woo_reference: product.codigo,
      });
    }
  }
  const { error: cleanup } = await shop.admin.from("retail_order_live_quotes")
    .delete().eq("organization_id", org).lt("expires_at", new Date().toISOString());
  if (cleanup) throw new Error("live_quote_cleanup_failed");
  // No complete product records or media are saved. This quotation expires
  // even if the request crashes before the short transactional consumption.
  const { error } = await shop.admin.from("retail_order_live_quotes").upsert({
    organization_id: org, actor_id: actor, request_id: request,
    requested_items: items, priced: {
      items: priced,
      product_cents: priced.reduce((total, line) => total + line.quantity * line.unit_cents, 0),
    },
    expires_at: new Date(Date.now() + 90_000).toISOString(),
  }, { onConflict: "organization_id,request_id,actor_id" });
  if (error) throw new Error("live_quote_save_failed");
}

export async function discardLiveRetailQuote(org: string, actor: string, request: string) {
  // A failed call must never leave a reusable quote under a different actor.
  await createAdminClient().from("retail_order_live_quotes").delete()
    .eq("organization_id", org).eq("actor_id", actor).eq("request_id", request);
}
