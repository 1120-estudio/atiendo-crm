import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrderReviews } from "./OrderReviews";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/hooks/i18n/useT", async () => {
  const { traduzir } = await import("@/lib/i18n/dicionario");
  return { useT: () => (text: string) => traduzir(text, "es") };
});
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post } }));
const item = { id: "review", conversation_id: "chat", created_at: "2026-12-10T17:00:00Z", verified_at: null, customer_name: "QA" };

function show(conversationId?: string, canWrite?: boolean) {
  const db = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={db}>
    <OrderReviews organizationId="org" {...(conversationId ? { conversationId } : {})} {...(canWrite !== undefined ? { canWrite } : {})} />
  </QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.resetAllMocks(); });
describe("possible orders for human verification", () => {
  it("links the candidate to the chat without showing a direct verification action in the queue", async () => {
    get.mockResolvedValue({ data: { total: 1, reviews: [item] } });
    show();
    expect(await screen.findByRole("link", { name: "Abrir conversación" })).toHaveAttribute("href", "/app/inbox?id=chat");
    expect(screen.queryByRole("button", { name: "Marcar como verificado" })).not.toBeInTheDocument();
  });
  it("verifies from the conversation, then shows the saved status", async () => {
    get.mockResolvedValueOnce({ data: { total: 1, reviews: [item] } })
      .mockResolvedValue({ data: { total: 1, reviews: [{ ...item, verified_at: "2026-12-10T17:05:00Z" }] } });
    post.mockResolvedValue({ data: { verified: true } });
    show("chat", true);
    fireEvent.click(await screen.findByRole("button", { name: "Marcar como verificado" }));
    expect(await screen.findByText("Pedido verificado · QA")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/api/v1/retail-order-reviews", { review_id: "review" });
    expect(screen.queryByText(/pagado/i)).not.toBeInTheDocument();
  });
  it("keeps read-only users from verifying", async () => {
    get.mockResolvedValue({ data: { total: 1, reviews: [item] } });
    show("chat", false);
    expect(await screen.findByText(/Posible pedido · QA/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Marcar como verificado" })).not.toBeInTheDocument();
  });
});
