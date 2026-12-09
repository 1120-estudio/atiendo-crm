// Marcadores operacionais já usados pela Sofía. Eles não representam nem
// comprovam uma venda, um pagamento, um pedido ou um compromisso de envio.
const ordemDeAcompanhamento = ["verificar comprobante", "posible pedido"];

export function etiquetasDeAcompanhamento(etiquetas: readonly string[]): string[] {
  // A classificação aceita maiúsculas, mas o servidor filtra pelo texto
  // exato que veio do vocabulário. Não fabrique nem transforme o valor.
  const ordem = (valor: string) => ordemDeAcompanhamento.indexOf(valor.trim().toLowerCase());
  return [...new Set(etiquetas)].filter((valor) => ordem(valor) >= 0)
    .sort((a, b) => ordem(a) - ordem(b));
}
