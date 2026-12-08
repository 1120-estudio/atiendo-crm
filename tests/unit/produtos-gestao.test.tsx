import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
  refresh: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: mocks }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: mocks.error }));

import { ProdutosClient } from "@/app/app/products/_client";
import type { Produto } from "@/lib/schemas/produtos";

const produto: Produto = {
  id: "11111111-1111-4111-8111-111111111111",
  codigo: "EST-1",
  nome: "Estante",
  descricao: "Cinco níveis\nAço resistente",
  marca: "Marca",
  categoria: "Móveis",
  preco_cents: 2495000,
  moeda: "COP",
  custo_cents: 2000000,
  controla_estoque: true,
  quantidade: 3,
  ativo: false,
  origem: "manual",
  imagem_url: null,
  fotos: [],
  updated_at: "2026-10-11T00:00:00Z",
};
const textos = { titulo: "Produtos", subtitulo: "", vazio: "", vazioDica: "", variantes: ["variante", "variantes"] as [string, string] };
function tela(itens: Produto[], podeEditar = true, busca = "", urlsDasFotos = {}) {
  return (
    <ProdutosClient
      inicial={itens}
      busca={busca}
      moeda="COP"
      urlsDasFotos={urlsDasFotos}
      podeEditar={podeEditar}
      textos={textos}
    />
  );
}
function montar(itens: Produto[] = [produto], podeEditar = true) {
  return render(tela(itens, podeEditar));
}
function preencher(campo: string, valor: string) {
  fireEvent.change(screen.getByTestId(campo), { target: { value: valor } });
}
beforeEach(() => vi.clearAllMocks());

describe("gestão do catálogo", () => {
  it("cadastra descrição e características e mostra o preço interpretado em COP", async () => {
    montar([]);
    fireEvent.click(screen.getByTestId("novo-produto"));
    preencher("produto-codigo", "EST-1");
    preencher("produto-nome", "Estante");
    preencher("produto-descricao", "Cinco níveis\nAço resistente");
    preencher("produto-preco", "24950");
    expect(screen.getByTestId("preco-interpretado").textContent?.replace(/\u00a0/g, " ")).toBe(
      "Valor que será salvo: $ 24.950 (COP)",
    );
    fireEvent.click(screen.getByTestId("salvar-produto"));
    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        "/api/v1/products",
        expect.objectContaining({
          preco_cents: 2495000,
          descricao: "Cinco níveis\nAço resistente",
        }),
      ),
    );
    expect(mocks.post.mock.calls[0]?.[1]).not.toHaveProperty("moeda");
  });

  it("edita produto desativado sem multiplicar o preço nem perder descrição e custo", async () => {
    montar();
    fireEvent.click(screen.getByTestId("editar-EST-1"));
    expect(screen.getByTestId("produto-preco")).toHaveValue("24950.00");
    expect(screen.getByTestId("produto-descricao")).toHaveValue(produto.descricao);
    preencher("produto-preco", "29950");
    preencher("produto-descricao", "Seis níveis\nGarantia de um ano");
    fireEvent.click(screen.getByTestId("salvar-produto"));
    await waitFor(() =>
      expect(mocks.patch).toHaveBeenCalledWith(
        `/api/v1/products/${produto.id}`,
        expect.objectContaining({
          preco_cents: 2995000,
          custo_cents: 2000000,
          quantidade: 3,
          descricao: "Seis níveis\nGarantia de um ano",
        }),
      ),
    );
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.patch.mock.calls[0]?.[1]).not.toHaveProperty("ativo");
  });

  it("permite limpar descrição, marca e categoria de um produto existente", async () => {
    montar();
    fireEvent.click(screen.getByTestId("editar-EST-1"));
    preencher("produto-descricao", "");
    fireEvent.change(screen.getByLabelText("Marca"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Categoria"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("salvar-produto"));
    await waitFor(() =>
      expect(mocks.patch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          descricao: "",
          marca: "",
          categoria: "",
        }),
      ),
    );
  });

  it("edita na moeda original do produto mesmo se a empresa agora usa outra moeda", async () => {
    montar([{ ...produto, moeda: "USD", preco_cents: 2995003 }]);
    fireEvent.click(screen.getByTestId("editar-EST-1"));
    expect(screen.getByTestId("produto-preco")).toHaveValue("29950.03");
    expect(screen.getByTestId("preco-interpretado")).toHaveTextContent("$29,950.03 (USD)");
    fireEvent.click(screen.getByTestId("salvar-produto"));
    await waitFor(() =>
      expect(mocks.patch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          preco_cents: 2995003,
        }),
      ),
    );
    expect(mocks.patch.mock.calls[0]?.[1]).not.toHaveProperty("moeda");
  });

  it("cancela a exclusão sem remover nada e só exclui após confirmação", async () => {
    montar();
    fireEvent.click(screen.getByTestId("excluir-EST-1"));
    expect(mocks.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(mocks.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("excluir-EST-1"));
    fireEvent.click(screen.getByTestId("confirmar-exclusao-produto"));
    await waitFor(() =>
      expect(mocks.delete).toHaveBeenCalledWith(`/api/v1/products/${produto.id}`),
    );
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("mantém a confirmação aberta se a exclusão falhar", async () => {
    mocks.delete.mockRejectedValueOnce(new Error("indisponível"));
    montar();
    fireEvent.click(screen.getByTestId("excluir-EST-1"));
    fireEvent.click(screen.getByTestId("confirmar-exclusao-produto"));
    await waitFor(() => expect(mocks.error).toHaveBeenCalled());
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("mostra a família Woo em uma ficha, com preço, disponibilidade e ações por opção", async () => {
    const rosa: Produto = {
      ...produto, id: "rosa-id", codigo: "SF340-V3657", nome: "Cámara Rosa", origem: "woocommerce",
      woo_parent_id: 3656, woo_parent_nome: "Mini cámara", woo_parent_sku: "SF340",
      woo_variant_attributes: [{ name: "Color", option: "Rosa" }],
      woo_disponivel: true, moeda: "CRC", preco_cents: 1495000, ativo: true,
    };
    const celeste: Produto = {
      ...rosa, id: "celeste-id", codigo: "SF340-V3658", nome: "Cámara Celeste",
      woo_variant_attributes: [{ name: "Color", option: "Celeste" }],
      woo_disponivel: false, preco_cents: 1395000,
    };
    const { rerender } = montar([produto, rosa, celeste]);
    const lista = screen.getByTestId("lista-produtos");
    expect(lista.children).toHaveLength(2);
    const ficha = screen.getByTestId("ficha-woo-3656");
    expect(within(ficha).getByText("Mini cámara")).toBeInTheDocument();
    expect(within(ficha).getByText("2 variantes")).toBeInTheDocument();
    expect(within(ficha).getByTestId("produto-SF340-V3657")).toHaveTextContent(/14[\s.]950/);
    expect(within(ficha).getByTestId("produto-SF340-V3658")).toHaveTextContent("indisponível");
    rerender(tela([rosa, celeste], true, "SF340-V3658"));
    expect(screen.getByTestId("lista-produtos").children).toHaveLength(1);
    expect(screen.getByTestId("busca-produto")).toHaveValue("SF340-V3658");
    expect(ficha.querySelector("details")).toHaveAttribute("open");
    expect(within(ficha).getByText("Color: Rosa")).toBeInTheDocument();
    fireEvent.click(within(ficha).getByTestId("alternar-SF340-V3658"));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledWith("/api/v1/products/celeste-id", { ativo: false }));
  });

  it("envia a busca ao catálogo e distingue ausência de resultados de catálogo vazio", () => {
    render(tela([], true, "camera"));
    const form = screen.getByRole("search");
    expect(form).toHaveAttribute("action", "/app/products");
    expect(new FormData(form as HTMLFormElement).get("q")).toBe("camera");
    expect(screen.getByRole("button", { name: "Buscar" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Limpar" })).toHaveAttribute("href", "/app/products");
    expect(screen.getByTestId("produtos-vazio")).toHaveTextContent("Nenhum resultado");
  });

  it("permite leitura da descrição sem oferecer ações de escrita ao viewer", () => {
    montar([produto], false);
    expect(screen.getByText(/Cinco níveis/)).toBeInTheDocument();
    expect(screen.queryByTestId("editar-EST-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("excluir-EST-1")).not.toBeInTheDocument();
  });

  it("renders the main product gallery inside the grouped record without changing variant photo counts", () => {
    const rosa: Produto = {
      ...produto, id: "rosa", codigo: "SF340-V3657", nome: "Cámara Rosa", origem: "woocommerce",
      woo_parent_id: 3656, woo_parent_nome: "Mini cámara", woo_seen_at: "2026-12-08T01:00:00Z",
      woo_parent_fotos: ["family-one", "family-two", "family-one"], fotos: ["rose-only"],
    };
    const celeste: Produto = { ...rosa, id: "celeste", codigo: "SF340-V3658", nome: "Cámara Celeste", fotos: ["blue-only"] };
    render(tela([rosa, celeste], true, "cámara", {
      "family-one": "https://example.com/parent1.jpg", "family-two": "https://example.com/parent2.jpg",
      "rose-only": "https://example.com/rosa.jpg", "blue-only": "https://example.com/celeste.jpg",
    }));
    const galeria = screen.getByTestId("galeria-woo-3656");
    expect(within(galeria).getAllByRole("link")).toHaveLength(2);
    expect(within(galeria).getByRole("link", { name: "Mini cámara · 1" })).toHaveAttribute("href", "https://example.com/parent1.jpg");
    expect(screen.getByTestId("abrir-fotos-SF340-V3657")).toHaveTextContent("Fotos (1)");
    expect(screen.getByTestId("abrir-fotos-SF340-V3658")).toHaveTextContent("Fotos (1)");
  });
});
