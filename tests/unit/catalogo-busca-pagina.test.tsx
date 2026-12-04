import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "es" }),
  resolveActiveOrg: async () => ({ orgId: "org-loja", role: "viewer" }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: mocks.from }) }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: async () => "CRC" }));
vi.mock("@/lib/i18n/idiomaDaInstalacao", () => ({ tituloNoIdiomaDaInstalacao: () => "Productos" }));
vi.mock("@/app/app/products/_client", () => ({
  ProdutosClient: ({ inicial, busca }: { inicial: { codigo: string }[]; busca: string }) => (
    <div data-testid="resultado" data-busca={busca}>{inicial.map((p) => p.codigo).join(",")}</div>
  ),
}));

import ProdutosPage from "@/app/app/products/page";

describe("busca em Produtos", () => {
  it("procura a variante fora da página aberta, carrega a ficha inteira e mantém o escopo da loja", async () => {
    const simples = Array.from({ length: 500 }, (_, i) => ({
      id: `item-${i}`, nome: `Aro ${i}`, origem: "manual", codigo: `ARO-${i}`, ativo: true,
    }));
    const roda = {
      id: "rosa", nome: "Cámara Rosa", codigo: "SF340-V3657", origem: "woocommerce",
      woo_parent_id: 3656, woo_parent_nome: "Mini cámara", woo_parent_sku: "SF340", ativo: true,
    };
    const variantes = [roda, { ...roda, id: "celeste", nome: "Cámara Celeste", codigo: "SF340-V3658" }];
    const indice = [...simples, ...variantes];
    const eq = vi.fn();
    const or = vi.fn();
    const select = vi.fn((colunas: string) => {
      const detalhe = colunas.includes("woo_disponivel");
      const builder = {
        order: () => builder,
        eq: (coluna: string, valor: string) => { eq(coluna, valor); return builder; },
        or: (filtro: string) => { or(filtro); return builder; },
        range: async (de: number, ate: number) => ({ data: (detalhe ? variantes : indice).slice(de, ate + 1) }),
      };
      return builder;
    });
    mocks.from.mockReturnValue({ select });
    render(await ProdutosPage({ searchParams: Promise.resolve({ q: "sf340-v3658" }) }));
    expect(screen.getByTestId("resultado")).toHaveAttribute("data-busca", "sf340-v3658");
    expect(screen.getByTestId("resultado")).toHaveTextContent("SF340-V3657,SF340-V3658");
    expect(eq.mock.calls).toEqual(Array.from({ length: 3 }, () => ["organization_id", "org-loja"]));
    expect(or).toHaveBeenCalledExactlyOnceWith("and(origem.eq.woocommerce,woo_parent_id.in.(3656))");
    expect(select.mock.calls[0]?.[0]).toContain("woo_parent_sku");
  });
});
