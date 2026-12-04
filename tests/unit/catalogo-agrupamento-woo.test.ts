import { describe, expect, it } from "vitest";
import { agruparFichas, paginarFichas, urlDoCatalogo, validarBuscaCatalogo } from "@/lib/catalogo/agrupamento-woo";

describe("paginação das fichas do catálogo", () => {
  it("conta a família inteira uma vez, mesmo se as variantes não forem consecutivas", () => {
    const rosa = { id: "rosa", origem: "woocommerce", woo_parent_id: 3656, nome: "Cámara Rosa", ativo: false };
    const celeste = { ...rosa, id: "celeste", nome: "Cámara Celeste", ativo: true };
    const standAlone = { id: "simple", origem: "woocommerce", woo_parent_id: null, nome: "Aro", ativo: true };
    const manual = { id: "manual", origem: "manual", woo_parent_id: 3656, nome: "Zebra", ativo: true };
    const linhas = [rosa, standAlone, manual, celeste];
    expect(paginarFichas(linhas, 1, 2)).toEqual({ total: 3, chaves: ["produto:simple", "woo:3656"] });
    expect(paginarFichas(linhas, 2, 2)).toEqual({ total: 3, chaves: ["produto:manual"] });
    expect(agruparFichas(linhas).get("woo:3656")?.map((p) => p.id)).toEqual(["rosa", "celeste"]);
  });
});

describe("busca em todo o catálogo antes da paginação", () => {
  const comuns = Array.from({ length: 100 }, (_, i) => ({
    id: `id-${i}`, origem: "manual", nome: `Aro ${i}`, ativo: true, codigo: `ARO-${i}`,
  }));
  const rosa = {
    id: "rosa", origem: "woocommerce", woo_parent_id: 3656, nome: "Cámara Rosa", ativo: false,
    woo_parent_nome: "Mini cámara", woo_parent_sku: "SF340", codigo: "SF340-V3657",
    marca: "Juguetes", categoria: "Electrónica",
  };
  const celeste = { ...rosa, id: "celeste", nome: "Cámara Celeste", codigo: "SF340-V3658", ativo: true };
  const catalogo = [...comuns, rosa, celeste];

  it.each(["camara", "CAMARA celeste", "sf340", "sf340-v3658", "juguetes electronica"])(
    "encontra uma ficha da página 2 por %s, com todas as opções",
    (busca) => {
      expect(paginarFichas(catalogo, 1, 100).chaves).not.toContain("woo:3656");
      expect(paginarFichas(catalogo, 2, 100).chaves).toEqual(["woo:3656"]);
      const resultado = paginarFichas(catalogo, 1, 100, busca);
      expect(resultado).toEqual({ total: 1, chaves: ["woo:3656"] });
      expect(agruparFichas(catalogo).get(resultado.chaves[0]!)?.map((p) => p.id)).toEqual(["rosa", "celeste"]);
    },
  );

  it("conta e pagina só os resultados e diferencia uma busca sem respostas", () => {
    expect(paginarFichas(catalogo, 2, 10, "aro").total).toBe(100);
    expect(paginarFichas(catalogo, 2, 10, "aro").chaves).toHaveLength(10);
    expect(paginarFichas(catalogo, 1, 100, "inexistente")).toEqual({ total: 0, chaves: [] });
    expect(new URL(urlDoCatalogo("cámara + luz", 2), "http://localhost").searchParams.get("q")).toBe("cámara + luz");
    expect(urlDoCatalogo("carro")).toBe("/app/products?q=carro");
    expect(validarBuscaCatalogo(["a", "b"])).toBe("");
  });
});
