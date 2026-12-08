import { describe, expect, it } from "vitest";
import { etiquetasDeAcompanhamento } from "@/lib/inbox/etiquetas-de-acompanhamento";

describe("etiquetasDeAcompanhamento", () => {
  it("destaca verificação antes de possível pedido e preserva o valor exato do filtro", () => {
    expect(etiquetasDeAcompanhamento(["Posible pedido", "Verificar comprobante", "Posible pedido"]))
      .toEqual(["Verificar comprobante", "Posible pedido"]);
  });

  it("não cria etiquetas nem classifica venda, pagamento ou menção parcial", () => {
    expect(etiquetasDeAcompanhamento([
      "pago confirmado", "venta cerrada", "no verificar comprobante", "posible pedido cancelado",
    ])).toEqual([]);
  });
});
