import { describe, expect, it, vi, beforeEach } from "vitest";
import { crmSearchProducts } from "@/lib/mcp/tools/comercio";
import type { McpContext } from "@/lib/mcp/types";
import { obterWooLivePorReferencia, procurarWooLive, videosWoo } from "./live";

const connection = { url: "https://store.example", enabled: true, catalog_mode: "live", credentials_enc: "encrypted" };
const key = `ck_${"a".repeat(40)}`;
const secret = `cs_${"b".repeat(40)}`;
const mocked = vi.hoisted(() => ({ remote: vi.fn(), requests: [] as Array<{url: string; auth?: string}> }));
vi.mock("./http", () => ({
  buscarSeguro: (url: string, auth?: string) => {
    mocked.requests.push({ url, auth });
    return mocked.remote(url);
  },
  jsonLimitado: async (raw: unknown) => raw,
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: async () => JSON.stringify({ consumer_key: `ck_${"a".repeat(40)}`, consumer_secret: `cs_${"b".repeat(40)}` }),
}));

const image = (src: string, id = 1) => ({ id, src });
const base = {
  id: 123, name: "Taladro 18V", sku: "SF123", type: "simple",
  status: "publish", stock_status: "instock", manage_stock: true,
  stock_quantity: 5, purchasable: true, price: "10000", description: "Paquete: pequeño",
  images: [image("https://cdn.example/demo.jpg"), image("https://cdn.example/demo.jpg", 2)],
  meta_data: [{ key: "_product_video_url", value: "https://store.example/demo.mp4" }],
  categories: [{ name: "Herramientas" }],
};
function banco(org = "org-own", conn: unknown = connection) {
  const tables: string[] = [];
  const selectors: Array<{ table: string; key: string; value: string }> = [];
  const db = {
    from(table: string) {
      tables.push(table);
      const q = {
        select: () => q,
        eq: (key: string, value: string) => {
          selectors.push({ table, key, value }); return q;
        },
        maybeSingle: async () => ({ data: table === "woocommerce_connections" ? conn : null, error: null }),
        single: async () => ({ data: { currency: "CRC" }, error: null }),
      };
      return q;
    },
  };
  return { tables, selectors, ctx: { organizationId: org, role: "agent", supabase: db } as unknown as McpContext };
}
const input = { termo: "SF123", limite: 8, somente_disponiveis: true };
function fakeWoo(p: Record<string, unknown> = base) {
  return (url: string) => {
    if (url.includes("/settings/general")) return [{ id: "woocommerce_currency", value: "CRC" }];
    if (url.includes("/products/categories")) return [];
    if (url.includes("/products/123")) return p;
    if (url.includes("/products?")) return [p];
    throw new Error("unexpected route");
  };
}

beforeEach(() => {
  mocked.requests.length = 0;
  mocked.remote.mockReset();
  mocked.remote.mockImplementation(fakeWoo());
});

describe("crm_search_products consults Woo live with trusted organization scope", () => {
  it("uses current price, stock and media counts, without reading/writing a local catalog", async () => {
    const b = banco();
    const r = await crmSearchProducts.handler(input, b.ctx);
    expect(r).toMatchObject({ fonte: "woocommerce_live", produtos: [
      { codigo: "WOO-123", sku: "SF123", preco_cents: 1_000_000, disponivel: true, fotos: 1, videos: 1 },
    ] });
    expect(b.tables).toEqual(["woocommerce_connections", "organizations"]);
    expect(b.selectors).toEqual([
      { table: "woocommerce_connections", key: "organization_id", value: "org-own" },
      { table: "organizations", key: "id", value: "org-own" },
    ]);
    expect(mocked.requests.every(req =>
      req.url.startsWith(connection.url + "/wp-json/wc/v3/") &&
      req.auth === `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`
    )).toBe(true);
    mocked.remote.mockImplementation(fakeWoo({ ...base, price: "13500" }));
    expect(await crmSearchProducts.handler(input, b.ctx)).toMatchObject({ produtos: [{ preco_cents: 1_350_000 }] });
    mocked.remote.mockImplementation(fakeWoo({ ...base, stock_quantity: 0 }));
    expect(await crmSearchProducts.handler(input, b.ctx)).toMatchObject({ produtos: [], motivo: "varredura_parcial" });
    expect(b.tables).not.toContain("catalog_products");
  });

  it.each([
    [ "paused", { ...connection, enabled: false }, "CRC", base ],
    [ "currency mismatch", connection, "USD", base ],
    [ "unproven stock", connection, "CRC", { ...base, stock_status: undefined } ],
  ])("fails safely: %s", async (_name, conn, moeda, product) => {
    mocked.remote.mockImplementation((url: string) =>
      url.includes("/settings/general")
        ? [{ id: "woocommerce_currency", value: moeda }]
        : fakeWoo(product as Record<string, unknown>)(url));
    const b = banco("org-own", conn);
    expect(await crmSearchProducts.handler(input, b.ctx)).toMatchObject({
      produtos: [], motivo: "woocommerce_indisponivel",
    });
    expect(b.tables).not.toContain("catalog_products");
  });

  it("fails safely on HTTP outage, without stating that the whole shop is empty", async () => {
    mocked.remote.mockRejectedValue(new Error("503"));
    expect(await crmSearchProducts.handler(input, banco().ctx)).toMatchObject({
      produtos: [], motivo: "woocommerce_indisponivel",
    });
    mocked.remote.mockImplementation((url: string) =>
      url.includes("/settings/general") ? [{ id: "woocommerce_currency", value: "CRC" }] : []);
    expect(await crmSearchProducts.handler(input, banco().ctx)).toMatchObject({
      produtos: [], motivo: "varredura_parcial",
    });
  });

  it("keeps a second organization's independent connection", async () => {
    const other = banco("org-other", { ...connection, url: "https://othershop.example" });
    mocked.remote.mockImplementation(fakeWoo({ ...base, price: "16000" }));
    expect(await crmSearchProducts.handler(input, other.ctx)).toMatchObject({ produtos: [{ preco_cents: 1_600_000 }] });
    expect(mocked.requests.every(r => r.url.startsWith("https://othershop.example/"))).toBe(true);
    expect(other.selectors.every(s => s.value === "org-other")).toBe(true);
  });
});

describe("live product references", () => {
  const parent = { ...base, id: 50, type: "variable", name: "Camiseta", sku: "CA50", purchasable: false };
  const azul = { ...base, id: 51, parent_id: 50, type: "variation", sku: "CA50AZ", attributes: [{ name: "Color", option: "Azul" }], price: "100.50", images: [], image: image("https://cdn.example/azul.jpg"), meta_data: [], description: "" };
  const rojo = { ...azul, id: 52, sku: "CA50RO", attributes: [{ name: "Color", option: "Rojo" }], image: image("https://cdn.example/rojo.jpg"), stock_quantity: 0 };
  const get = async (path: string) => {
    if (path === "products/50") return parent;
    if (path === "products/50/variations/51") return azul;
    if (path === "products/50/variations/52") return rojo;
    if (path.startsWith("products/50/variations?")) return [azul, rojo];
    if (path.includes("sku=CA50AZ")) return [azul];
    if (path.includes("sku=CA50")) return [parent];
    if (path.includes("/categories?")) return [];
    return [parent];
  };
  it("does not sell the variable parent and only attaches the exact variant image", async () => {
    expect(await obterWooLivePorReferencia(get, "CRC", "CA50")).toBeNull();
    expect(await obterWooLivePorReferencia(get, "CRC", "CA50AZ")).toMatchObject({
      codigo: "WOO-50-V51", preco_cents: 10_050, fotos: ["https://cdn.example/azul.jpg"], videos: [],
    });
    expect(await procurarWooLive(get, "CRC", { ...input, termo: "camiseta" })).toMatchObject({
      produtos: [{ codigo: "WOO-50-V51", disponivel: true }],
    });
    expect(await obterWooLivePorReferencia(get, "CRC", "WOO-50-V52")).toMatchObject({
      woo_disponivel: false,
    });
  });
  it("does not quote an unpublished, hidden or unpriced product", async () => {
    for (const p of [{ ...base, status: "draft" }, { ...base, catalog_visibility: "hidden" }, { ...base, price: "" }]) {
      const resultado = await procurarWooLive(async path => path.includes("/categories?") ? [] : [p], "CRC", input);
      expect(resultado.produtos).toEqual([]);
    }
  });
  it("recognizes only explicit direct MP4s, not arbitrary private metadata or embeds", () => {
    expect(videosWoo({
      description: '<video><source src="https://media.example/c.mp4"></video><iframe src="https://youtube.com/x"></iframe>',
      short_description: "",
      meta_data: [
        { key: "_product_video_url", value: "https://media.example/a.mp4" },
        { key: "_secret", value: "https://media.example/private.mp4" },
        { key: "video_url", value: "https://host.example/watch?v=2" },
      ],
      videos: ["https://media.example/a.mp4", { url: "https://media.example/b.mp4" }],
    })).toEqual(["https://media.example/a.mp4", "https://media.example/b.mp4", "https://media.example/c.mp4"]);
  });
});
