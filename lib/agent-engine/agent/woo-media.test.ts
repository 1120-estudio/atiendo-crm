import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { lerWooMedia, prepararMidiasWooLive, usaCatalogoWooLive, videoMp4Valido } from "./woo-media";

const org = "11111111-1111-4111-8111-111111111111";
const conv = "22222222-2222-4222-8222-222222222222";
const calls = vi.hoisted(() => ({
  downloaded: [] as Array<{ url: string; auth?: string }>,
  uploads: [] as Array<{ bucket: string; path: string; mime: string }>,
  seen: new Set<string>(),
  bytes: Buffer.from([]),
  video: Buffer.from([]),
  rows: [] as unknown[][],
}));
const product = {
  id: 123, name: "Taladro", sku: "SF123", type: "simple", status: "publish", stock_status: "instock",
  manage_stock: false, purchasable: true, price: "17500",
  images: [
    { id: 1, src: "https://cdn.example/a.jpg" },
    { id: 2, src: "https://cdn.example/b.jpg" },
  ],
  videos: ["https://cdn.example/product.mp4"],
};
vi.mock("@/lib/woocommerce/http", () => ({
  buscarSeguro: async (url: string, auth?: string) => {
    calls.downloaded.push({ url, auth });
    if (url.startsWith("https://shop.example/")) {
      return url.includes("settings/general") ? [{ id: "woocommerce_currency", value: "CRC" }] : product;
    }
    return new Response(Uint8Array.from(url.endsWith(".mp4") ? calls.video : calls.bytes));
  },
  jsonLimitado: async (raw: unknown) => raw,
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: async () => JSON.stringify({ consumer_key: `ck_${"a".repeat(40)}`, consumer_secret: `cs_${"b".repeat(40)}` }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        single: async () => ({ data: { currency: "CRC" }, error: null }),
        maybeSingle: async () => ({ data: table === "woocommerce_connections" ? {
          url: "https://shop.example", catalog_mode: "live", enabled: true, credentials_enc: "crypted",
        } : null, error: null }),
      };
      return q;
    },
    storage: { from: (bucket: string) => ({
      upload: async (path: string, _body: Buffer, opts: { contentType: string }) => {
        calls.uploads.push({ bucket, path, mime: opts.contentType });
        return { error: null };
      },
    }) },
  }),
}));
const db = {
  async query(sql: string, args: unknown[]) {
    calls.rows.push(args);
    if (sql.includes("from woocommerce_connections")) return { rows: [{ catalog_mode: "live" }] };
    return { rows: calls.seen.has(String(args[3])) ? [{ media_storage_path: args[3] }] : [] };
  },
};

beforeEach(async () => {
  calls.downloaded.length = calls.uploads.length = calls.rows.length = 0;
  calls.seen.clear();
  calls.bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "white" } }).jpeg().toBuffer();
  calls.video = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.from([0, 0, 0, 0]), Buffer.from("mp41mp42")]);
});

describe("Woo attachments use conversation-owned media, not copies in the product catalog", () => {
  it("checks mode by tenant and prepares one image when identical content is referenced twice", async () => {
    expect(await usaCatalogoWooLive(db as never, org)).toBe(true);
    expect(calls.rows[0]).toEqual([org]);
    const result = await prepararMidiasWooLive(db as never, { tenantId: org, conversationId: conv, codigo: "WOO-123", kind: "image" });
    expect(result).toMatchObject({ ok: true, tinha: 1, fotos: [{ mime: "image/jpeg", catalogProductCode: "WOO-123" }] });
    expect(calls.uploads).toHaveLength(1);
    expect(calls.uploads[0]).toMatchObject({ bucket: "whatsapp-media", path: expect.stringMatching(new RegExp(`^${org}/${conv}/catalogo-`)) });
    expect(calls.downloaded.filter(c => c.url.startsWith("https://cdn.example/")).every(c => c.auth === undefined)).toBe(true);
    calls.seen.add(calls.uploads[0]!.path);
    calls.uploads.length = 0;
    expect(await prepararMidiasWooLive(db as never, { tenantId: org, conversationId: conv, codigo: "WOO-123", kind: "image" })).toMatchObject({ ok: true, fotos: [], jaEnviadas: 1 });
    expect(calls.uploads).toHaveLength(0);
  });

  it("prepares validated MP4 without pretending it is a photo", async () => {
    expect(videoMp4Valido(calls.video)).toBe(true);
    const result = await prepararMidiasWooLive(db as never, { tenantId: org, conversationId: conv, codigo: "WOO-123", kind: "video" });
    expect(result).toMatchObject({ ok: true, fotos: [{ mime: "video/mp4", catalogProductCode: "WOO-123" }] });
    expect(calls.uploads).toEqual([
      { bucket: "whatsapp-media", path: expect.stringMatching(/woo-video-.*\.mp4$/), mime: "video/mp4" },
    ]);
    calls.video = Buffer.from("not video");
    calls.uploads.length = 0;
    expect(await prepararMidiasWooLive(db as never, { tenantId: org, conversationId: conv, codigo: "WOO-123", kind: "video" })).toMatchObject({ ok: true, fotos: [], tinha: 1 });
    expect(calls.uploads).toHaveLength(0);
  });

  it("rejects oversized streams regardless of content-length", async () => {
    await expect(lerWooMedia(new Response(new Uint8Array(10), { headers: { "content-length": "1" } }), 9)).rejects.toThrow("woo_media_too_large");
  });
});

describe("video attachment claims", () => {
  it("requires a real file for direct video attachment claims, not offers", async () => {
    const { afirmaVideoPresente } = await import("./woo-media");
    expect(afirmaVideoPresente("Aquí tienes el vídeo del producto")).toBe(true);
    expect(afirmaVideoPresente("Te mando el video")).toBe(true);
    expect(afirmaVideoPresente("Video adjunto")).toBe(true);
    expect(afirmaVideoPresente("¿Quieres ver un video?")).toBe(false);
    expect(afirmaVideoPresente("No tengo un video disponible")).toBe(false);
  });
});
