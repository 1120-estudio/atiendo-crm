import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), sign: vi.fn(), connectionEq: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (table: string) => {
    if (table !== "woocommerce_connections") throw new Error("unexpected privileged table read");
    return { select: () => ({ eq: (key: string, value: string) => {
      mocks.connectionEq(key, value);
      return { maybeSingle: async () => ({ data: null, error: null }) };
    } }) };
  }, storage: { from: () => ({ createSignedUrls: mocks.sign }) } }) }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "es" }),
  resolveActiveOrg: async () => ({ orgId: "org-loja", role: "viewer" }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: mocks.from }) }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: async () => "CRC" }));
vi.mock("@/lib/i18n/idiomaDaInstalacao", () => ({ tituloNoIdiomaDaInstalacao: () => "Productos" }));
vi.mock("@/app/app/products/_client", () => ({
  ProdutosClient: ({ inicial, busca, urlsDasFotos }: { inicial: { codigo: string }[]; busca: string; urlsDasFotos: Record<string, string> }) => (
    <div data-testid="resultado" data-busca={busca} data-fotos={JSON.stringify(Object.keys(urlsDasFotos))}>{inicial.map((p) => p.codigo).join(",")}</div>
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
    expect(mocks.connectionEq).toHaveBeenCalledWith("organization_id", "org-loja");
    expect(eq.mock.calls).toEqual(Array.from({ length: 3 }, () => ["organization_id", "org-loja"]));
    expect(or).toHaveBeenCalledExactlyOnceWith("and(origem.eq.woocommerce,woo_parent_id.in.(3656))");
    expect(select.mock.calls[0]?.[0]).toContain("woo_parent_sku");
  });

  it("signs only this tenant's current parent gallery plus its exact variant photos", async () => {
    const newest = "org-loja/woo-parent-3656/12345678-1234-1234-1234-123456789abc.jpg";
    const stale = "org-loja/woo-parent-3656/22222222-2222-2222-2222-222222222222.jpg";
    const foreign = "other-org/woo-parent-3656/33333333-3333-3333-3333-333333333333.jpg";
    const variant = "org-loja/celeste/44444444-4444-4444-4444-444444444444.jpg";
    const linhas = [
      { id: "celeste", nome: "Cámara Celeste", codigo: "SF340-V3658", origem: "woocommerce",
        woo_parent_id: 3656, woo_seen_at: "2026-12-08T16:00:00Z", woo_parent_fotos: [newest, foreign, newest],
        woo_parent_nome: "Mini cámara", woo_parent_sku: "SF340", ativo: true, fotos: [variant] },
      { id: "rosa", nome: "Cámara Rosa", codigo: "SF340-V3657", origem: "woocommerce",
        woo_parent_id: 3656, woo_seen_at: "2026-11-08T15:00:00Z", woo_parent_fotos: [stale],
        woo_parent_nome: "Mini cámara", woo_parent_sku: "SF340", ativo: false, fotos: [] },
    ];
    const builder = {
      select: () => builder, order: () => builder, eq: () => builder, or: () => builder,
      range: async () => ({ data: linhas }),
    };
    mocks.from.mockReturnValue(builder);
    mocks.sign.mockResolvedValue({ data: [variant, newest].map(path => ({ path, signedUrl: "signed-url" })) });
    render(await ProdutosPage({ searchParams: Promise.resolve({ q: "sf340" }) }));
    expect(mocks.sign).toHaveBeenCalledExactlyOnceWith([variant, newest], 3600);
    expect(screen.getByTestId("resultado")).toHaveAttribute("data-fotos", JSON.stringify([variant, newest]));
  });
});
