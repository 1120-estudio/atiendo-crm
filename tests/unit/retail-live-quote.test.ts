import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  connection: vi.fn(), open: vi.fn(), lookup: vi.fn(), upsert: vi.fn(), remove: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/woocommerce/live", () => ({
  conexaoWooLive: m.connection, abrirWooLive: m.open, obterWooLivePorReferencia: m.lookup,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table !== "retail_order_live_quotes") throw new Error("unexpected table");
      return { upsert: m.upsert, delete: () => ({
        eq: () => ({ lt: m.remove, eq: () => ({ eq: m.remove }) }),
      }) };
    },
  }),
}));
import { lookupLiveRetailProduct, prepareLiveRetailQuote } from "@/lib/retail-orders/live-quote";

const product = {
  codigo: "WOO-900", sku: "SF900", nome: "Producto verificado", moeda: "CRC",
  preco_cents: 2500, woo_disponivel: true, controla_estoque: true, quantidade: 3,
};
beforeEach(() => {
  vi.resetAllMocks();
  m.connection.mockResolvedValue({ enabled: true });
  m.open.mockResolvedValue({ currency: "CRC", get: vi.fn() });
  m.lookup.mockResolvedValue(product);
  m.upsert.mockResolvedValue({ error: null });
  m.remove.mockResolvedValue({ error: null });
});
describe("human order: live shop is authoritative", () => {
  it("uses legacy only without a live connection", async () => {
    m.connection.mockResolvedValue(null);
    expect(await lookupLiveRetailProduct("org", "SF900")).toEqual({ live: false });
    expect(m.lookup).not.toHaveBeenCalled();
  });
  it("returns canonical product reference and verified price", async () => {
    expect(await lookupLiveRetailProduct("org", "SF900")).toEqual({
      live: true, product: { sku: "WOO-900", name: product.nome, unit_cents: 2500 },
    });
  });
  it("never treats a live failure or missing product as a local hit", async () => {
    m.lookup.mockResolvedValue(null);
    expect(await lookupLiveRetailProduct("org", "SF900")).toEqual({ live: true, product: null });
    m.lookup.mockRejectedValue(new Error("network"));
    await expect(lookupLiveRetailProduct("org", "SF900")).rejects.toThrow("network");
  });
  it("stores only server-priced order lines, tied to actor and request", async () => {
    const items = [{ sku: "SF900", quantity: 2 }];
    await prepareLiveRetailQuote("org", "actor", "request", items);
    expect(m.upsert).toHaveBeenCalledWith(expect.objectContaining({
      organization_id: "org", actor_id: "actor", request_id: "request",
      requested_items: items, priced: {
        items: [{ sku: "SF900", name: product.nome, quantity: 2, unit_cents: 2500, woo_reference: "WOO-900" }],
        product_cents: 5000,
      }, expires_at: expect.any(String),
    }), { onConflict: "organization_id,request_id,actor_id" });
  });
  it("rejects unconfirmed stock, duplicated variants, currency mismatch and out-of-stock", async () => {
    await expect(prepareLiveRetailQuote("org", "actor", "req", [{sku: "SF900", quantity: 4}])).rejects.toThrow("invalid_product");
    await expect(prepareLiveRetailQuote("org", "actor", "req", [{sku: "SF900", quantity: 1}, {sku: "WOO-900", quantity: 1}])).rejects.toThrow("duplicate_product");
    m.lookup.mockResolvedValue({ ...product, woo_disponivel: false });
    await expect(prepareLiveRetailQuote("org", "actor", "req", [{sku: "SF900", quantity: 1}])).rejects.toThrow("invalid_product");
    m.open.mockResolvedValue({ currency: "USD" });
    await expect(prepareLiveRetailQuote("org", "actor", "req", [{sku: "SF900", quantity: 1}])).rejects.toThrow("invalid_product");
    expect(m.upsert).not.toHaveBeenCalled();
  });
});
