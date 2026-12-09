import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RascunhosDePedidos } from "@/app/app/ai/agents/[id]/_components/RascunhosDePedidos";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const { patch, showApiError } = vi.hoisted(() => ({ patch: vi.fn(), showApiError: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError }));

function renderSettings(initial: boolean, disabled?: boolean) {
  render(
    <IdiomaProvider locale="es">
      <RascunhosDePedidos agentId="test-agent" initial={initial} disabled={disabled} />
    </IdiomaProvider>,
  );
  return screen.getByRole("switch", { name: "Activar borradores de pedidos en este agente" });
}

describe("opt-in de borradores de pedidos por agente", () => {
  beforeEach(() => {
    patch.mockReset();
    showApiError.mockReset();
  });

  it("starts disabled and only updates this agent's specific config key", async () => {
    patch.mockResolvedValue({});
    const toggle = renderSettings(false);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(patch).toHaveBeenCalledExactlyOnceWith("/api/v1/ai/agents/test-agent", {
      config: { order_drafts_enabled: true },
    });
  });

  it("does not claim to have saved if the write was rejected", async () => {
    patch.mockRejectedValue(new Error("denied"));
    const toggle = renderSettings(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(showApiError).toHaveBeenCalledTimes(1));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("respects the settings page's read-only mode", () => {
    const toggle = renderSettings(true, true);
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(toggle);
    expect(patch).not.toHaveBeenCalled();
  });
});
