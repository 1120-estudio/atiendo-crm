import { describe, expect, it } from "vitest";
import { agruparFichas, paginarFichas } from "@/lib/catalogo/agrupamento-woo";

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
