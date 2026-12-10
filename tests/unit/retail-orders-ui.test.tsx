import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RetailOrder } from "@/lib/retail-orders/model";

const mock = vi.hoisted(() => ({
  search: "",
  get: vi.fn(),
  post: vi.fn(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mock.search),
  useRouter: () => ({ push: mock.push }),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: mock.get, post: mock.post } }));
vi.mock("@/hooks/i18n/useT", async () => {
  const { traduzir } = await import("@/lib/i18n/dicionario");
  return { useT: () => (text: string) => traduzir(text, "es") };
});

import { OrderCard } from "@/components/pedidos/OrderCard";
import { ConversationOrders } from "@/components/pedidos/ConversationOrders";
import { OrdersWorkspace } from "@/components/pedidos/OrdersWorkspace";
import { centsFromInput, costaRicaInstant, primaryOrderAction } from "@/components/pedidos/order-ui";

const ID = "9f520781-1a92-4bfc-a398-76cbcfda4102";
const CHAT = "9f520781-1a92-4bfc-a398-76cbcfda4103";
const RECEIPT = "9f520781-1a92-4bfc-a398-76cbcfda4104";
const DELIVERY = "9f520781-1a92-4bfc-a398-76cbcfda4105";
const ORG = "9f520781-1a92-4bfc-a398-76cbcfda4106";

const order: RetailOrder = {
  id: ID, conversation_id: CHAT, customer_name: "Cliente de prueba", method: "prepaid", delivery: "shipping",
  delivery_message_id: DELIVERY, receipt_message_id: RECEIPT,
  items: [{ sku: "SKU1", name: "Producto de prueba", quantity: 2, unit_cents: 1000000 }],
  product_cents: 2000000, shipping_cents: 250000, total_cents: 2250000, stage: "draft", lane: "verify",
  shipping_ready: true, attention_reason: null, payment_status: "unpaid", invoice: null, version: 1,
  created_at: "2026-12-08T14:30:00Z", confirmed_at: null, updated_at: "2026-12-08T14:30:00Z",
};

function withQueries(element: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}
const orderProps = { organizationId: ORG, canWrite: true, canReverse: false };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mock.search = "";
});

describe("Pedidos: etapas, cobro e dados de entrega", () => {
  it("separa confirmação, entrega e repasse na contraentrega", () => {
    const cod = { ...order, method: "cod" as const, receipt_message_id: null };
    expect(primaryOrderAction(cod)).toBe("confirm");
    expect(primaryOrderAction({ ...cod, stage: "confirmed" })).toBe("dispatch");
    expect(primaryOrderAction({ ...cod, stage: "dispatched" })).toBe("deliver");
    expect(primaryOrderAction({ ...cod, stage: "delivered" })).toBe("collect");
    expect(primaryOrderAction({ ...cod, stage: "delivered", payment_status: "paid" })).toBe(null);
    expect(primaryOrderAction({ ...cod, stage: "confirmed", delivery: "pickup" })).toBe("deliver");
  });

  it("confirma prepago somente após comprovante e revisão de envio", () => {
    expect(primaryOrderAction(order)).toBe("collect");
    expect(primaryOrderAction({ ...order, receipt_message_id: null })).toBe("receipt");
    expect(primaryOrderAction({ ...order, shipping_ready: false })).toBe("delivery_details");
    expect(primaryOrderAction({ ...order, delivery_message_id: null })).toBe("delivery_details");
    expect(primaryOrderAction({ ...order, attention_reason: "amount_mismatch" })).toBe("resolve");
  });

  it("abre o comprovante só na rota existente e exige conferência antes de confirmar", async () => {
    mock.post.mockResolvedValue({ data: { ...order, stage: "confirmed", payment_status: "paid" } });
    withQueries(<OrderCard order={order} {...orderProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar pago" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("link", { name: "Abrir comprobante" })).toHaveAttribute("href", `/api/v1/messages/${RECEIPT}/media`);
    expect(within(dialog).getByRole("textbox", { name: "Monto recibido (₡)" })).toHaveValue("22500.00");
    expect(within(dialog).getByRole("button", { name: "Confirmar pago" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Fecha y hora del movimiento (Costa Rica)"), { target: { value: "2026-12-08T23:59" } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Verifiqué el monto que recibió la tienda." }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirmar pago" }));
    await waitFor(() => expect(mock.post).toHaveBeenCalledWith("/api/v1/retail-orders", expect.objectContaining({
      action: "collect", order_id: ID, version: 1, amount_cents: 2250000, effective_at: "2026-12-09T05:59:00.000Z",
      request_id: expect.any(String),
    })));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("mantém leitores sem botões de alteração e separa entregue de cobrado", () => {
    withQueries(<OrderCard order={{ ...order, method: "cod", stage: "delivered", payment_status: "unpaid" }}
      {...orderProps} canWrite={false} />);
    expect(screen.getByText("Entregado")).toBeVisible();
    expect(screen.getByText("Sin cobrar")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Registrar cobro" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir conversación" })).toHaveAttribute("href", `/app/inbox?id=${CHAT}`);
  });

  it("só carrega pedidos de um chat quando a pessoa abre o painel", async () => {
    mock.get.mockImplementation(async (url: string) => ({ data: url.startsWith("/api/v1/retail-order-reviews?")
      ? { reviews: [], total: 0 } : { orders: [order], page: 1, total: 1 } }));
    withQueries(<ConversationOrders conversationId={CHAT} {...orderProps} />);
    expect(mock.get).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/v1\/retail-order-reviews\?/), expect.anything());
    expect(mock.get).not.toHaveBeenCalledWith(expect.stringMatching(/^\/api\/v1\/retail-orders\?/), expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Pedidos de esta conversación" }));
    expect(await screen.findByRole("dialog")).toBeVisible();
    expect(await screen.findByText("Cliente de prueba", { exact: false })).toBeVisible();
    expect(mock.get).toHaveBeenCalledWith(`/api/v1/retail-orders?conversation_id=${CHAT}&page=1`, expect.anything());
  });

  it("expõe Novo pedido na conversa apenas para quem pode cadastrar", async () => {
    mock.get.mockImplementation(async (url: string) => ({ data: url.startsWith("/api/v1/retail-order-reviews?")
      ? { reviews: [], total: 0 } : { orders: [], page: 1, total: 0 } }));
    const readOnly = withQueries(<ConversationOrders conversationId={CHAT} {...orderProps} canWrite={false} />);
    expect(screen.queryByRole("button", { name: "Nuevo pedido" })).not.toBeInTheDocument();
    readOnly.unmount();
    withQueries(<ConversationOrders conversationId={CHAT} {...orderProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Nuevo pedido" }));
    expect(await screen.findByRole("dialog")).toBeVisible();
    await waitFor(() => expect(mock.get).toHaveBeenCalledWith(`/api/v1/retail-orders?conversation_id=${CHAT}&page=1`, expect.anything()));
    expect(mock.post).not.toHaveBeenCalled();
  });

  it("não apresenta falha de carregamento como fila vazia", async () => {
    mock.get.mockRejectedValue(new Error("falha de rede"));
    withQueries(<OrdersWorkspace today="2026-12-08" {...orderProps} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudieron cargar los pedidos.");
    expect(screen.queryByText("No hay pedidos con estos filtros.")).not.toBeInTheDocument();
  });

  it("liga o relatório diário ao corte de recebimento sem confundir com o de confirmação", async () => {
    mock.search = "view=performance&from=2026-12-01&to=2026-12-08";
    mock.get.mockResolvedValue({ data: {
      days: [{ day: "2026-12-07", confirmed_orders: 2, collected_orders: 1, product_cents: 2000000,
        shipping_cents: 250000, reversed_cents: 0, net_cents: 2250000 }],
      queues: { confirm: 3, verify: 2, dispatch: 5, collect: 1, attention: 2 },
    } });
    withQueries(<OrdersWorkspace today="2026-12-08" {...orderProps} />);
    const row = await screen.findByRole("row", { name: /2026.*2.*1/ });
    expect(within(row).getByRole("link", { name: "2" })).toHaveAttribute("href", "/app/pedidos?tab=all&date_basis=confirmed&from=2026-12-07&to=2026-12-07");
    expect(within(row).getByRole("link", { name: "1" })).toHaveAttribute("href", "/app/pedidos?tab=all&date_basis=collected&from=2026-12-07&to=2026-12-07");
    expect(screen.getByRole("link", { name: "Verificar pago: 2" })).toHaveAttribute("href", "/app/pedidos?tab=verify");
  });

  it("interpreta o valor no formato local e guarda a data de Costa Rica", () => {
    expect(centsFromInput("22.500,05")).toBe(2250005);
    expect(centsFromInput("22.500")).toBe(2250000);
    expect(centsFromInput("22500.05")).toBe(2250005);
    expect(centsFromInput("42,000")).toBe(4200000);
    expect(centsFromInput("42,000.15")).toBe(4200015);
    expect(centsFromInput("1 234,50")).toBe(123450);
    expect(centsFromInput("12.000,999")).toBe(null);
    expect(centsFromInput("123,4,5")).toBe(null);
    expect(centsFromInput("1234,567")).toBe(null);
    expect(centsFromInput("-1")).toBe(null);
    expect(costaRicaInstant("2026-12-01T00:00")).toBe("2026-12-01T06:00:00.000Z");
  });
});
