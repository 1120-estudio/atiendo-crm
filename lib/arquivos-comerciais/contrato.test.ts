import { describe, expect, it } from "vitest";
import { afirmaArquivoSemAnexo, caminhoArquivo, farejarArquivo, limiteArquivo, nomeSeguro, selecionarArquivos, solicitaDadosPagamento } from "./contrato";

const org = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const bytes = (s: string) => new TextEncoder().encode(s);
describe("biblioteca comercial — validação e busca", () => {
  it("reconhece imagens e PDF pelos bytes, nunca um SVG disfarçado", () => {
    expect(farejarArquivo(new Uint8Array([255,216,255,224]), "falso.pdf")).toBe("image/jpeg");
    expect(farejarArquivo(new Uint8Array([137,80,78,71,13,10,26,10]), "qr.png")).toBe("image/png");
    expect(farejarArquivo(bytes("%PDF-1.4\n1 0 obj\n%%EOF\n"), "x.png")).toBe("application/pdf");
    expect(farejarArquivo(bytes("%PDF-1.4 sem fim"), "x.pdf")).toBeNull();
    expect(farejarArquivo(bytes("<svg><script>alert(1)</script></svg>"), "q.png")).toBeNull();
    expect(farejarArquivo(bytes("<html>abc</html>"), "q.txt")).toBeNull();
    expect(farejarArquivo(bytes("texto,comercial"), "x.csv")).toBe("text/csv");
  });
  it("reconhece contêiner MP4 e impõe os limites efetivos do canal", () => {
    const mp4 = new Uint8Array([0,0,0,24,...bytes("ftypisom"),0,0,0,0,...bytes("isommp42")]);
    expect(farejarArquivo(mp4, "video.jpg")).toBe("video/mp4");
    mp4.set(bytes("evil"),4);
    expect(farejarArquivo(mp4, "video.mp4")).toBeNull();
    expect(limiteArquivo("image/png")).toBe(5_000_000);
    expect(limiteArquivo("video/mp4")).toBe(16_000_000);
  });
  it("os caminhos são derivados da org e do id; recusa traversal e tipo errado", () => {
    expect(nomeSeguro("../../Catálogo bonito.pdf", "application/pdf")).toBe("Catalogo-bonito.pdf");
    expect(caminhoArquivo(org,id,"Catalogo.pdf","application/pdf")).toBe(`${org}/${id}/Catalogo.pdf`);
    expect(caminhoArquivo(org,id,"../outro.pdf","application/pdf")).toBeNull();
    expect(caminhoArquivo(org,id,"Catalogo.png","application/pdf")).toBeNull();
  });
  it("encontra catálogo por palavras-chave; não mostra inativos nem QR sem termo de pagamento", () => {
    const lista = [
      { titulo: "Catálogo de equipos", descricao: "Estética", categoria: "catalogo" as const, nome_arquivo: "equipos.pdf", ativo: true },
      { titulo: "QR SINPE", descricao: "Pago", categoria: "pagamento" as const, nome_arquivo: "qr.png", ativo: true },
      { titulo: "Catálogo anterior", descricao: "Estética", categoria: "catalogo" as const, nome_arquivo: "catalogo.pdf", ativo: false },
    ];
    expect(selecionarArquivos(lista, "catálogo",8)).toEqual([lista[0]]);
    expect(selecionarArquivos(lista, "QR",8)).toEqual([lista[1]]);
    expect(selecionarArquivos(lista, "dame esto",8)).toEqual([]);
    expect(selecionarArquivos(lista, "catálogo de belleza",8)).toEqual([]);
  });
  it("QR requer pedido do cliente, não confirmação anterior de pagamento", () => {
    expect(solicitaDadosPagamento("Me pasas el código QR para pagar?")).toBe(true);
    expect(solicitaDadosPagamento("QR")).toBe(true);
    expect(solicitaDadosPagamento("Ya hice el pago")).toBe(false);
    expect(solicitaDadosPagamento("Envio catálogo?")).toBe(false);
  });
  it("distingue a afirmação de envio da oferta", () => {
    expect(afirmaArquivoSemAnexo("Te adjunto el catálogo PDF.")).toBe(true);
    expect(afirmaArquivoSemAnexo("¿Te gustaría ver el catálogo?")).toBe(false);
  });
});
