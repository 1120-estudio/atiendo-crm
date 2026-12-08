import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  status: {} as Record<string, unknown>,
  parentSku: "SKU-DEMO",
  galleryFixture: false,
  sharedGallery: false,
  sharedGalleryEmpty: false,
  sharedGalleryUpdated: false,
  galleryCleared: false,
  malformedPhoto: false,
  photoFails: false,
  photoFetches: [] as string[],
  photoRemovals: [] as string[],
  photoUploads: [] as string[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => ({ data: true, error: null }),
    storage: { from: () => ({ upload: async (path: string) => {
      state.photoUploads.push(path);
      return { error: null };
    } }) },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let update: Record<string, unknown> | undefined;
      let limit = Infinity;
      const result = () => {
        if (table === "woocommerce_connections") {
          if (update) Object.assign(state.status, update);
          return { data: { url: "https://store.example", page: 1, credentials_enc: "encrypted", preservar_conteudo: true }, error: null };
        }
        if (table === "organizations") return { data: { currency: "CRC" }, error: null };
        const rows = state.rows.filter(row => Object.entries(filters).every(([key, value]) => row[key] === value)).slice(0, limit);
        return { data: rows.length === 1 ? rows[0] : null, error: rows.length > 1 ? { code: "multiple" } : null };
      };
      const query = {
        select() { return query; },
        order() { return query; },
        limit(value: number) { limit = value; return query; },
        eq(key: string, value: unknown) { filters[key] = value; return query; },
        update(values: Record<string, unknown>) { update = values; return query; },
        single: async () => result(),
        maybeSingle: async () => result(),
        then(resolve: (value: ReturnType<typeof result>) => unknown) { return Promise.resolve(result()).then(resolve); },
        async upsert(values: Record<string, unknown>) {
          const collision = state.rows.some(row => row.id !== values.id && row.organization_id === values.organization_id && (row.codigo === values.codigo || row.woo_id === values.woo_id));
          if (collision) return { error: { code: "23505" } };
          const index = state.rows.findIndex(row => row.id === values.id);
          if (index < 0) state.rows.push(values); else state.rows[index] = values;
          return { error: null };
        },
      };
      return query;
    },
  }),
}));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: async () => JSON.stringify({ consumer_key: "test", consumer_secret: "test" }) }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/catalogo/fotos-no-bucket", () => ({ apagarDoBucket: async (_org: string, _id: string, paths: string[]) => {
  state.photoRemovals.push(...paths);
} }));
vi.mock("./http", () => ({
  jsonLimitado: async (value: unknown) => value,
  buscarSeguro: async (url: string) => {
    if (url.includes("settings/general")) return [{ id: "woocommerce_currency", value: "CRC" }];
    if (url === "not-a-url") throw new Error("url_invalida");
    if (url.startsWith("https://media.example/")) {
      state.photoFetches.push(url);
      const flaky = url.endsWith("flaky.jpg") || url.endsWith("photo9-v2.jpg");
      if (flaky && state.photoFails) throw new Error("woocommerce_http_503");
      return new Response(Uint8Array.from([0xff, 0xd8, 0xff, ...Buffer.from(url), 0xff, 0xd9]));
    }
    if (state.sharedGallery) {
      const imagens = Array.from({ length: 9 }, (_, i) => ({
        id: i + 1,
        src: `https://media.example/photo${i + 1}${state.sharedGalleryUpdated && i >= 7 ? "-v2" : ""}.jpg`,
      }));
      if (url.includes("/variations?")) return new URL(url).searchParams.get("page") === "1"
        ? [102, 101].map((id, index) => ({ id, sku: state.parentSku, price: "100", image: imagens[index], images: [] })) : [];
      return [{ id: 100, type: "variable", name: "Cámara", sku: state.parentSku, price: "100",
        images: state.sharedGalleryEmpty ? [] : [...imagens, imagens[0], { ...imagens[0], id: 999 }] }];
    }
    if (state.galleryFixture) return [
      { id: 201, name: "Cámara", sku: "CAMERA", price: "15000", stock_status: "outofstock",
        manage_stock: true, stock_quantity: 0, images: state.galleryCleared ? [] : [
          { id: 1, src: state.malformedPhoto ? "not-a-url" : "https://media.example/flaky.jpg" },
          { id: 2, src: "https://media.example/new.jpg" },
        ] },
      { id: 202, name: "Barras", sku: "BARRAS", price: "20000", images: [] },
    ];
    if (url.includes("/variations?")) return new URL(url).searchParams.get("page") === "1"
      ? [102, 101].map(id => ({ id, sku: state.parentSku, price: "100", images: [] })) : [];
    return [{ id: 100, type: "variable", name: "Cámara", sku: state.parentSku, price: "100", images: [] }];
  },
}));

import { sincronizarWoo } from "./sincronizar";

describe("WooCommerce inherited variation SKUs", () => {
  beforeEach(() => {
    state.rows = []; state.status = {}; state.parentSku = "SKU-DEMO";
    state.galleryFixture = false; state.galleryCleared = false; state.malformedPhoto = false; state.photoFails = false;
    state.sharedGallery = false; state.sharedGalleryEmpty = false; state.sharedGalleryUpdated = false;
    state.photoFetches = []; state.photoRemovals = []; state.photoUploads = [];
  });

  it("recovers a partial import, keeps another tenant untouched and is idempotent", async () => {
    state.rows.push(
      { id: "existing-blue", organization_id: "store-a", codigo: "SKU-DEMO", woo_id: 102, ativo: false, descricao: "Revisada", fotos: [] },
      { id: "other-tenant", organization_id: "store-b", codigo: "SKU-DEMO-V101", woo_id: 101, ativo: true, descricao: "Otra empresa", fotos: [] },
    );
    const other = { ...state.rows[1] };
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(await sincronizarWoo("store-a")).toBe(true);
    const imported = state.rows.filter(row => row.organization_id === "store-a");
    expect(imported).toHaveLength(2);
    expect(imported.map(row => row.codigo).sort()).toEqual(["SKU-DEMO-V101", "SKU-DEMO-V102"]);
    expect(imported.find(row => row.woo_id === 102)).toMatchObject({ id: "existing-blue", descricao: "Revisada", ativo: false });
    expect(imported.every(row => row.ativo === false)).toBe(true);
    expect(state.rows.find(row => row.id === "other-tenant")).toEqual(other);
    expect(state.status.last_error).toBeNull();
  });

  it("does not link sibling variations to an existing manual parent SKU", async () => {
    const manual = { id: "manual-parent", organization_id: "store-a", codigo: "SKU-DEMO", woo_id: null, ativo: true, descricao: "Manual", fotos: [] };
    state.rows.push({ ...manual });
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.rows).toHaveLength(3);
    expect(state.rows.find(row => row.id === manual.id)).toEqual(manual);
    expect(state.rows.filter(row => row.woo_id != null).map(row => row.codigo).sort()).toEqual(["SKU-DEMO-V101", "SKU-DEMO-V102"]);
  });

  it("updates price and stock, advances the cursor, and retries only the failed photo", async () => {
    state.galleryFixture = true;
    state.photoFails = true;
    const old = "store-a/existing-camera/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg";
    const failing = "https://media.example/flaky.jpg";
    const ready = "https://media.example/new.jpg";
    state.rows.push({ id: "existing-camera", organization_id: "store-a", woo_id: 201,
      codigo: "CAMERA", preco_cents: 1400000, quantidade: 5, woo_disponivel: true, ativo: true,
      descricao: "Revisada", fotos: [old], ficha_woocommerce: { images: [{ id: 3, src: "https://media.example/old.jpg" }] },
    });

    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.rows.find(row => row.woo_id === 201)).toMatchObject({
      preco_cents: 1500000, quantidade: 0, woo_disponivel: false, ativo: true,
      descricao: "Revisada", fotos: [old], ficha_woocommerce: { orbit_media_pending: expect.any(Object) },
    });
    expect(state.rows.find(row => row.woo_id === 202)).toMatchObject({ preco_cents: 2000000 });
    expect(state.status).toMatchObject({ page: 2, last_error: null });
    expect(state.photoFetches).toEqual([failing, ready]);
    expect(state.photoUploads).toHaveLength(1);
    expect(state.photoRemovals).toEqual([]);

    const staged = state.photoUploads[0];
    state.photoFails = false;
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.rows.find(row => row.woo_id === 201)).toMatchObject({
      fotos: [state.photoUploads[1], staged], ficha_woocommerce: { orbit_media_pending: null },
    });
    expect(state.photoFetches).toEqual([failing, ready, failing]);
    expect(state.photoRemovals).toEqual([old]);
  });

  it("discards staged media when WooCommerce removes the replacement gallery", async () => {
    state.galleryFixture = true;
    state.photoFails = true;
    expect(await sincronizarWoo("store-a")).toBe(true);
    const staged = state.photoUploads[0];
    expect(staged).toBeDefined();
    expect(state.rows.find(row => row.woo_id === 201)?.fotos).toEqual([]);

    state.galleryCleared = true;
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.rows.find(row => row.woo_id === 201)).toMatchObject({
      fotos: [], ficha_woocommerce: { images: [], orbit_media_pending: null },
    });
    expect(state.photoFetches).toHaveLength(2);
    expect(state.photoRemovals).toEqual([staged]);
  });

  it("does not reject the product page for a malformed photo URL", async () => {
    state.galleryFixture = true;
    state.malformedPhoto = true;
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.rows).toHaveLength(2);
    expect(state.rows.find(row => row.woo_id === 201)).toMatchObject({ preco_cents: 1500000, fotos: [] });
    expect(state.status).toMatchObject({ page: 2, last_error: null });
  });

  it("imports the nine parent photos once, preserves exact variant photos, and clears only the parent gallery", async () => {
    state.sharedGallery = true;
    state.rows.push({
      id: "existing-blue", organization_id: "store-a", codigo: "SKU-DEMO-V102", woo_id: 102,
      woo_parent_id: 100, ativo: true, descricao: "Revisada", fotos: [],
    });
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.rows).toHaveLength(2);
    const album = state.photoUploads.filter(path => path.startsWith("store-a/woo-parent-100/"));
    const variants = state.photoUploads.filter(path => !album.includes(path));
    expect(album).toHaveLength(9);
    expect(variants).toHaveLength(2);
    expect(state.rows[0]).toMatchObject({
      descricao: "Revisada", fotos: [variants[0]], ficha_woocommerce: { orbit_parent_gallery: { fotos: album } },
    });
    expect(state.rows[1]).toMatchObject({
      fotos: [variants[1]], ficha_woocommerce: { orbit_parent_gallery: { fotos: album } },
    });
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.photoUploads).toHaveLength(11);

    state.sharedGalleryEmpty = true;
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.rows.map(p => p.fotos)).toEqual(variants.map(photo => [photo]));
    expect(state.rows[0]).toMatchObject({ ficha_woocommerce: { orbit_parent_gallery: { fotos: [], pendente: false } } });
    expect(new Set(state.photoRemovals)).toEqual(new Set(album));
  });

  it("exposes the last valid parent gallery while a changed source fails and retries only that source", async () => {
    state.sharedGallery = true;
    expect(await sincronizarWoo("store-a")).toBe(true);
    const album = state.photoUploads.filter(path => path.startsWith("store-a/woo-parent-100/"));
    state.photoFetches = [];
    state.sharedGalleryUpdated = true;
    state.photoFails = true;
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.photoFetches).toEqual(["https://media.example/photo8-v2.jpg", "https://media.example/photo9-v2.jpg"]);
    expect(state.rows[0]).toMatchObject({ ficha_woocommerce: { orbit_parent_gallery: { fotos: album, pendente: true } } });
    expect(state.photoRemovals).toEqual([]);
    expect(state.status).toMatchObject({ page: 2, last_error: null });

    state.photoFails = false;
    state.photoFetches = [];
    expect(await sincronizarWoo("store-a")).toBe(true);
    expect(state.photoFetches).toEqual(["https://media.example/photo9-v2.jpg"]);
    expect(state.rows[0]).toMatchObject({ ficha_woocommerce: { orbit_parent_gallery: {
      fotos: [...album.slice(0, 7), ...state.photoUploads.slice(-2)], pendente: false,
    } } });
    expect(new Set(state.photoRemovals)).toEqual(new Set(album.slice(7)));
  });
});
