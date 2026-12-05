import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: "",
  useCases: vi.fn(),
  useCase: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock("@/components/inbox/InboxLayout", () => ({
  InboxLayout: ({ workspaceNav }: { workspaceNav?: ReactNode }) => <div>{workspaceNav}Conversas atuais</div>,
}));
vi.mock("@/hooks/ai/useCases", () => ({ useCases: mocks.useCases, useCase: mocks.useCase }));
vi.mock("@/app/app/ai/cases/_components/CaseReplyPanel", () => ({ CaseReplyPanel: () => null }));
vi.mock("@/app/app/ai/cases/_components/CaseChatPanel", () => ({ CaseChatPanel: () => null }));

import { InboxWorkspace } from "@/components/inbox/InboxWorkspace";

const item = {
  id: "case-1",
  title: "Verificar disponibilidade",
  contact_name: "Contato de teste",
  opened_at: "2026-11-10T12:00:00Z",
  status: "resolved",
  conversation_id: "conv-1",
};

afterEach(() => {
  vi.restoreAllMocks();
  mocks.useCases.mockReset();
  mocks.useCase.mockReset();
  mocks.query = "";
});

describe("Conversas e Casos são modos da mesma caixa de entrada", () => {
  it("abre Casos ao lado de Conversas e preserva o filtro da conversa", () => {
    mocks.query = "filter=mine&id=chat-1";
    render(<InboxWorkspace podeVerCasos />);
    expect(screen.getByRole("link", { name: "Conversas" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Casos" })).toHaveAttribute("href", "/app/inbox?filter=mine&id=chat-1&mode=cases");
    expect(mocks.useCases).not.toHaveBeenCalled();
  });

  it("nem mostra nem consulta Casos para um vínculo sem a opção, mesmo com URL direta", () => {
    mocks.query = "mode=cases&caseId=outro";
    render(<InboxWorkspace podeVerCasos={false} />);
    expect(screen.getByText("Conversas atuais")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Casos" })).not.toBeInTheDocument();
    expect(mocks.useCases).not.toHaveBeenCalled();
    expect(mocks.useCase).not.toHaveBeenCalled();
  });

  it("abre um caso concluído, vai à conversa e volta ao mesmo filtro sem o detalhe", () => {
    mocks.query = "filter=mine&mode=cases&caseStatus=resolved&caseId=case-1&rascunho=anterior";
    mocks.useCases.mockReturnValue({ data: { cases: [item], open_count: 1 } });
    mocks.useCase.mockReturnValue({ data: { ...item, events: [] } });
    const push = vi.spyOn(window.history, "pushState").mockImplementation(() => {});
    const { rerender } = render(<InboxWorkspace podeVerCasos />);
    expect(screen.getByRole("tab", { name: "Concluídos" })).toHaveAttribute("aria-selected", "true");
    expect(mocks.useCases).toHaveBeenCalledWith("resolved");
    expect(mocks.useCase).toHaveBeenCalledWith("case-1");
    expect(screen.getByRole("link", { name: "Abrir conversa" })).toHaveAttribute(
      "href", "/app/inbox?filter=mine&caseStatus=resolved&id=conv-1&fromCase=1",
    );
    fireEvent.click(screen.getByRole("button", { name: "Voltar para Casos" }));
    expect(push).toHaveBeenCalledWith(null, "", "/app/inbox?filter=mine&mode=cases&caseStatus=resolved&rascunho=anterior");
    mocks.query = "filter=mine&caseStatus=resolved&id=conv-1&fromCase=1";
    rerender(<InboxWorkspace podeVerCasos />);
    expect(screen.getByRole("link", { name: "Voltar para Casos" })).toHaveAttribute(
      "href", "/app/inbox?filter=mine&caseStatus=resolved&id=conv-1&mode=cases",
    );
  });
});
