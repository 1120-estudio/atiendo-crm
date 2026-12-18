import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

import { corpoDoEnvio } from "../edge/crm/send-message";
import { solicitaGaleriaAdicional } from "./pedido-de-foto";
import {
  copiarFotoNoStorage,
  enviarComFotos,
  LIMITE_DA_LEGENDA,
  prepararFotosDoProduto,
  type FotoParaEnvio,
} from "./fotos-do-produto";

const { storageFrom } = vi.hoisted(() => ({ storageFrom: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: storageFrom } }),
}));

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const OUTRA_ORG = "aaaaaaaa-0000-4000-8000-000000000002";
const PRODUTO = "bbbbbbbb-0000-4000-8000-000000000001";
const CONVERSA = "cccccccc-0000-4000-8000-000000000001";
const CAPA = `${ORG}/${PRODUTO}/11111111-2222-4333-8444-555555555555.jpg`;
const SEGUNDA = `${ORG}/${PRODUTO}/66666666-7777-4888-8999-000000000000.png`;

function banco(linha: { id: string; fotos: string[] | null } | null, enviadas: string[] = []) {
  const query = vi.fn(async (sql: string, _valores: unknown[]) => ({
    rows: sql.includes('from catalog_products') ? (linha ? [linha] : []) :
      enviadas.map((media_storage_path) => ({ media_storage_path })),
  }));
  return { db: { query } as never, query };
}

describe("prepararFotosDoProduto — a foto do catálogo vai para a pasta da conversa", () => {
  it("duas consultas do mesmo produto: segundo envio é texto e não repete as duas fotos", async () => {
    const enviadas: string[] = [];
    const { db, query } = banco({ id: PRODUTO, fotos: [CAPA, SEGUNDA] }, enviadas);
    const copiar = vi.fn(async () => true);
    const entrada = { tenantId: ORG, conversationId: CONVERSA, codigo: "SF777" };
    const enviarTexto = vi.fn(async () => ({ kind: "sent" }));
    const enviarFoto = vi.fn(async (foto: FotoParaEnvio) => {
      enviadas.push(foto.storagePath);
      return { kind: "sent" };
    });
    const opts = { enviarTexto, enviarFoto, sleep: async () => undefined, jitter: () => 0 };
    const primeiro = await prepararFotosDoProduto(db, copiar, entrada);
    if (!primeiro.ok) throw new Error("produto ausente");
    await enviarComFotos("Sí, lo tenemos disponible", primeiro.fotos, opts);
    const segundo = await prepararFotosDoProduto(db, copiar, entrada);
    if (!segundo.ok) throw new Error("produto ausente");
    await enviarComFotos("Incluye dos baterías y cargador", segundo.fotos, opts);

    expect(enviarFoto).toHaveBeenCalledTimes(2);
    expect(enviarTexto).toHaveBeenNthCalledWith(1, "Sí, lo tenemos disponible");
    expect(enviarTexto).toHaveBeenNthCalledWith(2, "Incluye dos baterías y cargador");
    expect(copiar).toHaveBeenCalledTimes(2);
    expect(segundo).toEqual({ ok: true, fotos: [], tinha: 0, jaEnviadas: 2 });
    const consulta = query.mock.calls.find(([sql]) => sql.includes("from messages m"));
    expect(consulta?.[1]).toEqual([ORG, CONVERSA, enviadas, null]);
  });

  it.each([{ reenviar: true }, { pedidoCliente: "Sí, envíame la foto otra vez" }])("pedido explícito permite reenviar as fotos já enviadas: %j", async (pedido) => {
    const destino = `${ORG}/${CONVERSA}/catalogo-${CAPA.split('/').pop()}`;
    const { db, query } = banco({ id: PRODUTO, fotos: [CAPA] }, [destino]);
    const copiar = vi.fn(async () => true);
    const resultado = await prepararFotosDoProduto(db, copiar, {
      tenantId: ORG, conversationId: CONVERSA, codigo: "SF777", ...pedido,
    });
    expect(resultado.ok && resultado.fotos).toEqual([{ storagePath: destino, mime: "image/jpeg", catalogProductCode: "SF777" }]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(copiar).toHaveBeenCalledOnce();
  });

  it("envio parcial anterior só omite a foto aceita; as restantes continuam disponíveis", async () => {
    const destino = `${ORG}/${CONVERSA}/catalogo-${CAPA.split('/').pop()}`;
    const { db } = banco({ id: PRODUTO, fotos: [CAPA, SEGUNDA] }, [destino]);
    const copiar = vi.fn(async () => true);
    const r = await prepararFotosDoProduto(db, copiar, {
      tenantId: ORG, conversationId: CONVERSA, codigo: "SF777",
    });
    expect(copiar).toHaveBeenCalledExactlyOnceWith(SEGUNDA,
      `${ORG}/${CONVERSA}/catalogo-${SEGUNDA.split('/').pop()}`);
    expect(r.ok && { tinha: r.tinha, jaEnviadas: r.jaEnviadas }).toEqual({ tinha: 1, jaEnviadas: 1 });
  });

  it.each([
    ["Mandame otra foto de la cámara SF340", false],
    ["Envíame una foto diferente de la cámara SF340", true],
    ["Quiero ver la foto de la cámara SF340", true],
    ["No me reenvíes la misma foto, mandame otra de la cámara SF340", true],
  ] as const)("não repete a foto já enviada: %s (flag: %s)", async (pedidoCliente, reenviar) => {
    const destino = `${ORG}/${CONVERSA}/catalogo-${CAPA.split('/').pop()}`;
    const input = { tenantId: ORG, conversationId: CONVERSA, codigo: 'SF340', pedidoCliente, reenviar };
    const copiar = vi.fn(async () => true);
    const semAlternativa = banco({ id: PRODUTO, fotos: [CAPA] }, [destino]);
    expect(await prepararFotosDoProduto(semAlternativa.db, copiar, input))
      .toEqual({ ok: true, fotos: [], tinha: 0, jaEnviadas: 1 });
    expect(copiar).not.toHaveBeenCalled();

    const comAlternativa = banco({ id: PRODUTO, fotos: [CAPA, SEGUNDA] }, [destino]);
    const resultado = await prepararFotosDoProduto(comAlternativa.db, copiar, input);
    expect(resultado.ok && resultado.fotos).toHaveLength(1);
    expect(copiar).toHaveBeenCalledExactlyOnceWith(SEGUNDA,
      `${ORG}/${CONVERSA}/catalogo-${SEGUNDA.split('/').pop()}`);
  });

  it("copia cada foto para whatsapp-media/<org>/<conversa>/, na ordem da tela", async () => {
    const { db, query } = banco({ id: PRODUTO, fotos: [CAPA, SEGUNDA] });
    const copiar = vi.fn(async () => true);

    const r = await prepararFotosDoProduto(db, copiar, {
      tenantId: ORG,
      conversationId: CONVERSA,
      codigo: " IP15 ",
    });

    // O produto é procurado NA organização do job, ativo, pelo código sem espaço.
    expect(query.mock.calls[0]?.[1]).toEqual([ORG, "IP15"]);
    expect(copiar.mock.calls).toEqual([
      [CAPA, `${ORG}/${CONVERSA}/catalogo-11111111-2222-4333-8444-555555555555.jpg`],
      [SEGUNDA, `${ORG}/${CONVERSA}/catalogo-66666666-7777-4888-8999-000000000000.png`],
    ]);
    expect(r).toEqual({
      ok: true,
      tinha: 2,
      fotos: [
        { storagePath: `${ORG}/${CONVERSA}/catalogo-11111111-2222-4333-8444-555555555555.jpg`, mime: "image/jpeg", catalogProductCode: "IP15" },
        { storagePath: `${ORG}/${CONVERSA}/catalogo-66666666-7777-4888-8999-000000000000.png`, mime: "image/png", catalogProductCode: "IP15" },
      ],
    });
  });

  it("converte os bytes WebP do catálogo e envia a cópia JPEG na pasta da conversa", async () => {
    const origem = CAPA.replace(/\.jpg$/, ".webp");
    const destino = `${ORG}/${CONVERSA}/catalogo-${origem.split("/").pop()}.jpg`;
    const webp = await sharp({
      create: { width: 16, height: 12, channels: 4, background: "#ff000080" },
    }).webp().toBuffer();
    const download = vi.fn(async () => ({ data: new Blob([new Uint8Array(webp)]), error: null }));
    const upload = vi.fn(async (_path: string, _bytes: Buffer, _options: unknown) => ({ error: null }));
    storageFrom.mockImplementation((bucket: string) =>
      bucket === "catalog-photos" ? { download } : { upload });
    const log = { warn: vi.fn() };
    const { db } = banco({ id: PRODUTO, fotos: [origem] });

    const r = await prepararFotosDoProduto(db, copiarFotoNoStorage(log), {
      tenantId: ORG, conversationId: CONVERSA, codigo: "SF340",
    });

    expect(r).toEqual({ ok: true, tinha: 1, fotos: [{ storagePath: destino, mime: "image/jpeg", catalogProductCode: "SF340" }] });
    expect(download).toHaveBeenCalledExactlyOnceWith(origem);
    expect(storageFrom).toHaveBeenCalledWith("whatsapp-media");
    const [path, bytes, options] = upload.mock.calls[0]!;
    expect(path).toBe(destino);
    expect(options).toEqual({ contentType: "image/jpeg", upsert: false });
    expect(await sharp(bytes).metadata()).toMatchObject({ format: "jpeg", width: 16, height: 12, hasAlpha: false });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("reconhece o WebP já enviado antes da atualização e ainda permite reenvio em JPEG", async () => {
    const origem = CAPA.replace(/\.jpg$/, ".webp");
    const anterior = `${ORG}/${CONVERSA}/catalogo-${origem.split("/").pop()}`;
    const atual = `${anterior}.jpg`;
    const { db, query } = banco({ id: PRODUTO, fotos: [origem] }, [anterior, atual]);
    const copiar = vi.fn(async () => true);
    const entrada = { tenantId: ORG, conversationId: CONVERSA, codigo: "SF340" };

    expect(await prepararFotosDoProduto(db, copiar, entrada)).toEqual({
      ok: true, tinha: 0, jaEnviadas: 1, fotos: [],
    });
    expect(query.mock.calls[1]?.[1]).toEqual([ORG, CONVERSA, [anterior, atual], null]);
    expect(copiar).not.toHaveBeenCalled();

    expect(await prepararFotosDoProduto(db, copiar, { ...entrada, reenviar: true })).toEqual({
      ok: true, tinha: 1, fotos: [{ storagePath: atual, mime: "image/jpeg", catalogProductCode: "SF340" }],
    });
  });

  it("caminho de OUTRA organização na linha nunca é copiado (a cópia é por service role)", async () => {
    const alheio = `${OUTRA_ORG}/${PRODUTO}/11111111-2222-4333-8444-555555555555.jpg`;
    const { db } = banco({ id: PRODUTO, fotos: [alheio] });
    const copiar = vi.fn(async () => true);

    const r = await prepararFotosDoProduto(db, copiar, { tenantId: ORG, conversationId: CONVERSA, codigo: "IP15" });

    expect(copiar).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true, fotos: [], tinha: 0 });
  });

  it("código que não existe volta ao modelo como erro de ensino, sem copiar nada", async () => {
    const { db } = banco(null);
    const copiar = vi.fn(async () => true);

    const r = await prepararFotosDoProduto(db, copiar, { tenantId: ORG, conversationId: CONVERSA, codigo: "XX" });

    expect(r.ok).toBe(false);
    expect(copiar).not.toHaveBeenCalled();
  });

  it("foto que não copiou fica de fora e o resto segue — degradar, não derrubar", async () => {
    const { db } = banco({ id: PRODUTO, fotos: [CAPA, SEGUNDA] });
    const copiar = vi.fn(async (origem: string) => origem !== CAPA);

    const r = await prepararFotosDoProduto(db, copiar, { tenantId: ORG, conversationId: CONVERSA, codigo: "IP15" });

    expect(r.ok && r.fotos.map((f) => f.mime)).toEqual(["image/png"]);
    expect(r.ok && r.tinha).toBe(2);
  });
});

describe("enviarComFotos — texto e fotos têm envios independentes", () => {
  const FOTO_1: FotoParaEnvio = { storagePath: `${ORG}/${CONVERSA}/catalogo-1.jpg`, mime: "image/jpeg" };
  const FOTO_2: FotoParaEnvio = { storagePath: `${ORG}/${CONVERSA}/catalogo-2.jpg`, mime: "image/jpeg" };

  function canal(desfechos: string[] = []) {
    const enviados: Array<{ tipo: "texto" | "foto"; corpo: string; foto?: string }> = [];
    let i = 0;
    const proximo = () => ({ kind: desfechos[i++] ?? "sent", messageId: `m${i}` });
    return {
      enviados,
      opts: {
        enviarTexto: async (corpo: string) => (enviados.push({ tipo: "texto", corpo }), proximo()),
        enviarFoto: async (foto: FotoParaEnvio, legenda: string) => (
          enviados.push({ tipo: "foto", corpo: legenda, foto: foto.storagePath }), proximo()
        ),
        sleep: vi.fn(async () => undefined),
        jitter: () => 1500,
      },
    };
  }

  it("sem foto, é o envio de texto de sempre", async () => {
    const c = canal();
    await enviarComFotos("Custa R$ 10", [], c.opts);
    expect(c.enviados).toEqual([{ tipo: "texto", corpo: "Custa R$ 10" }]);
  });

  it("envia primeiro o texto e depois cada foto sem legenda, com pausa entre mensagens", async () => {
    const c = canal();
    await enviarComFotos("iPhone 15 por R$ 5.499", [FOTO_1, FOTO_2], c.opts);
    expect(c.enviados).toEqual([
      { tipo: "texto", corpo: "iPhone 15 por R$ 5.499" },
      { tipo: "foto", corpo: "", foto: FOTO_1.storagePath },
      { tipo: "foto", corpo: "", foto: FOTO_2.storagePath },
    ]);
    expect(c.opts.sleep).toHaveBeenCalledTimes(2);
  });

  it("texto maior que a legenda do WhatsApp sai como texto, e as fotos depois", async () => {
    const c = canal();
    const longo = "a".repeat(LIMITE_DA_LEGENDA + 1);
    await enviarComFotos(longo, [FOTO_1], c.opts);
    expect(c.enviados).toEqual([
      { tipo: "texto", corpo: longo },
      { tipo: "foto", corpo: "", foto: FOTO_1.storagePath },
    ]);
  });

  // O teto de mensagens do turno é medido ANTES DE CADA FOTO, contando o que
  // já saiu. Achado de revisão: com o teto calculado uma vez, antes do texto, a
  // descrição longa (texto à parte) não era descontada e o turno estourava.
  describe("teto de mensagens do turno (max_sends_per_turn)", () => {
    const FOTO_3: FotoParaEnvio = { storagePath: `${ORG}/${CONVERSA}/catalogo-3.jpg`, mime: "image/jpeg" };
    const comTeto = (c: ReturnType<typeof canal>, teto: number) => ({
      ...c.opts,
      restantes: () => teto - c.enviados.length,
    });

    it("descrição longa + 3 fotos com teto 3: o texto gasta uma, e só 2 fotos saem", async () => {
      const c = canal();
      const longo = "a".repeat(LIMITE_DA_LEGENDA + 1);
      await enviarComFotos(longo, [FOTO_1, FOTO_2, FOTO_3], comTeto(c, 3));
      expect(c.enviados).toHaveLength(3);
      expect(c.enviados.map((e) => e.tipo)).toEqual(["texto", "foto", "foto"]);
    });

    it("texto + 3 fotos com teto 3: o texto e só as 2 primeiras fotos saem", async () => {
      const c = canal();
      await enviarComFotos("Caneca por R$ 49", [FOTO_1, FOTO_2, FOTO_3], comTeto(c, 3));
      expect(c.enviados.map((e) => e.tipo)).toEqual(["texto", "foto", "foto"]);
    });

    it("seleção explícita envia três fotos com teto 3, sem quarta mensagem de texto", async () => {
      const c = canal();
      await enviarComFotos("Diseños Olaé", [FOTO_1, FOTO_2, FOTO_3], {
        ...comTeto(c, 3),
        legendaNoPrimeiroAnexo: true,
      });
      expect(c.enviados).toEqual([
        { tipo: "foto", corpo: "Diseños Olaé", foto: FOTO_1.storagePath },
        { tipo: "foto", corpo: "", foto: FOTO_2.storagePath },
        { tipo: "foto", corpo: "", foto: FOTO_3.storagePath },
      ]);
      expect(c.opts.sleep).toHaveBeenCalledTimes(2);
    });

    it("seleção explícita para após uma falha de mídia", async () => {
      const c = canal(["sent", "failed"]);
      const r = await enviarComFotos("Diseños Olaé", [FOTO_1, FOTO_2, FOTO_3], {
        ...comTeto(c, 3),
        legendaNoPrimeiroAnexo: true,
      });
      expect(c.enviados).toHaveLength(2);
      expect(r.kind).toBe("failed");
    });

    it("teto já gasto: só o texto sai, sem foto", async () => {
      const c = canal();
      await enviarComFotos("Caneca por R$ 49", [FOTO_1], { ...c.opts, restantes: () => 0 });
      expect(c.enviados).toEqual([{ tipo: "texto", corpo: "Caneca por R$ 49" }]);
    });
  });

  it("galeria pedida: texto separado e seis fotos pendentes, em ordem e com pausa", async () => {
    const c = canal();
    const fotos = Array.from({ length: 6 }, (_, i) => ({
      ...FOTO_1, storagePath: `${ORG}/${CONVERSA}/catalogo-galeria-${i}.jpg`,
    }));
    await enviarComFotos("Te comparto más vistas.", fotos, {
      ...c.opts,
      restantes: () => 10 - c.enviados.filter((m) => m.tipo === "foto").length,
    });
    expect(c.enviados[0]?.tipo).toBe("texto");
    expect(c.enviados.slice(1).map((m) => m.foto)).toEqual(fotos.map((f) => f.storagePath));
    expect(c.opts.sleep).toHaveBeenCalledTimes(6);
  });

  it.each([
    ["¿Me mandás más fotos del microscopio?", "SF1393", 4],
    ["¿La cámara puede almacenar más fotos?", "SF340", 2],
    ["Mandame el precio, vi más fotos en la publicación", "SF340", 2],
    ["¿Por qué me mandaste más fotos?", "SF1393", 2],
  ])("pedido atual com SKU e fotos preparadas: %s", async (pedido, codigo, esperadas) => {
    const c = canal();
    const galeria = solicitaGaleriaAdicional(pedido, 2);
    const pendentes = Array.from({ length: 4 }, (_, i) => ({
      ...FOTO_1, catalogProductCode: codigo, storagePath: `${ORG}/${CONVERSA}/${codigo}-${i + 3}.jpg`,
    }));
    await enviarComFotos("Esta es la información del producto.", pendentes, {
      ...c.opts,
      restantes: () => galeria ? 10 - c.enviados.filter((m) => m.tipo === "foto").length : 3 - c.enviados.length,
    });
    expect(c.enviados[0]?.tipo).toBe("texto");
    expect(c.enviados.slice(1).map((m) => m.foto)).toEqual(pendentes.slice(0, esperadas).map((f) => f.storagePath));
  });

  it("se o texto falha, nenhuma foto é tentada", async () => {
    const c = canal(["blocked"]);
    const r = await enviarComFotos("oi", [FOTO_1, FOTO_2], c.opts);
    expect(r.kind).toBe("blocked");
    expect(c.enviados).toEqual([{ tipo: "texto", corpo: "oi" }]);
  });

  it("se uma foto falha, o texto já foi enviado como mensagem separada", async () => {
    const c = canal(["sent", "blocked"]);
    const r = await enviarComFotos("oi", [FOTO_1, FOTO_2], c.opts);
    expect(r.kind).toBe("blocked");
    expect(c.enviados).toEqual([
      { tipo: "texto", corpo: "oi" },
      { tipo: "foto", corpo: "", foto: FOTO_1.storagePath },
    ]);
  });
});

describe("corpoDoEnvio — a foto chega ao handler como imagem da conversa", () => {
  const base = {
    tenantId: ORG,
    leadId: "lead",
    jobId: "job",
    seq: 1,
    conversationId: CONVERSA,
  };

  it("com media: type image, caminho e mime, e a legenda no body", () => {
    expect(
      corpoDoEnvio({ ...base, body: "legenda", media: { storagePath: "p.jpg", mime: "image/jpeg" } }, "k"),
    ).toEqual({
      conversation_id: CONVERSA,
      type: "image",
      media_storage_path: "p.jpg",
      media_mime: "image/jpeg",
      body: "legenda",
      metadata: { idempotency_key: "k" },
    });
  });

  it("guarda o código do catálogo na mensagem física da foto", () => {
    const corpo = corpoDoEnvio({
      ...base, body: "",
      media: { storagePath: "foto.jpg", mime: "image/jpeg", catalogProductCode: "SF340" },
    }, "k");
    expect(corpo.metadata).toEqual({ idempotency_key: "k", catalog_product_code: "SF340" });
  });

  it("foto sem legenda vai SEM body — o schema do envio recusa corpo vazio", () => {
    const corpo = corpoDoEnvio({ ...base, body: "", media: { storagePath: "p.jpg", mime: "image/jpeg" } }, "k");
    expect("body" in corpo).toBe(false);
  });

  it("texto comum segue texto", () => {
    expect(corpoDoEnvio({ ...base, body: "oi" }, "k")).toMatchObject({ type: "text", body: "oi" });
  });
});
