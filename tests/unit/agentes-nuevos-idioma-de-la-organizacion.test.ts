import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/v1/ai/agents/route";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ORG = "7607a3f8-25f6-40e9-a818-50ac345fb2ce";

function entorno(
  idioma: "pt-BR" | "es",
  locale: "pt-BR" | "es",
  error?: "locale" | "insert",
) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "usuario", idioma },
    org: { orgId: ORG },
  } as Awaited<ReturnType<typeof requireRole>>);

  const eq = vi.fn(() => ({
    maybeSingle: async () => error === "locale"
      ? { data: null, error: { message: "db failure" } }
      : { data: { locale }, error: null },
  }));
  const insert = vi.fn((row: Record<string, unknown>) => ({
    select: () => ({
      single: async () => error === "insert"
        ? { data: null, error: { message: "db failure" } }
        : { data: { id: "agent-1", ...row }, error: null },
    }),
  }));
  const from = vi.fn((table: string) => {
    if (table === "organizations") return { select: () => ({ eq }) };
    if (table === "ai_agents") return { insert };
    throw Error(`Tabla inesperada: ${table}`);
  });
  vi.mocked(createAdminClient).mockReturnValue({ from } as unknown as ReturnType<typeof createAdminClient>);
  return { from, eq, insert };
}

function crear(body: object) {
  return POST(new NextRequest("http://localhost/api/v1/ai/agents", {
    method: "POST",
    body: JSON.stringify(body),
  }));
}

beforeEach(() => vi.clearAllMocks());

describe("alta de un agente con el idioma de su organización", () => {
  it("persiste español para la organización activa aunque el administrador use portugués", async () => {
    const { eq, insert } = entorno("pt-BR", "es");
    const response = await crear({ name: "Paola" });
    expect(response.status).toBe(201);
    expect(eq).toHaveBeenCalledWith("id", ORG);
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      organization_id: ORG,
      system_prompt: expect.stringContaining("Responde en español"),
    }));
    expect((await response.json()).data.system_prompt).not.toContain("em português");
  });

  it("conserva portugués si es el idioma operativo que eligió la organización", async () => {
    const { insert } = entorno("es", "pt-BR");
    expect((await crear({ name: "Paola" })).status).toBe(201);
    expect(insert.mock.calls[0]?.[0]?.system_prompt).toMatch(/em português do Brasil/);
  });

  it("preserva el texto explícito sin depender de la lectura de idioma", async () => {
    const { from, insert } = entorno("es", "es", "locale");
    const system_prompt = "  Atiendes en nombre de Dommus. Responde en el idioma del cliente.  ";
    expect((await crear({ name: "Paola", system_prompt })).status).toBe(201);
    expect(from).not.toHaveBeenCalledWith("organizations");
    expect(insert.mock.calls[0]?.[0]?.system_prompt).toBe(system_prompt);
  });

  it("mantiene el 422 para un texto explícito demasiado corto", async () => {
    const { from } = entorno("es", "es");
    expect((await crear({ name: "Paola", system_prompt: "Hola" })).status).toBe(422);
    expect(from).not.toHaveBeenCalled();
  });

  it("traduce el fallo de alta al idioma del operador sin cambiar el código", async () => {
    entorno("es", "pt-BR", "insert");
    const response = await crear({ name: "Paola" });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toEqual({
      code: "internal_error", message: "Error al crear el agente.",
    });
  });

  it("usa el mismo error traducido si falla la creación de un agente con versión", async () => {
    const { from } = entorno("es", "pt-BR", "insert");
    const response = await crear({
      name: "Paola",
      version: {
        system_prompt: "Atiendes en nombre de Dommus.",
        provider: "openai",
        model: "gpt-6-luna",
        credential_id: null,
        channel_session_id: null,
      },
    });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toEqual({
      code: "internal_error", message: "Error al crear el agente.",
    });
    expect(from).not.toHaveBeenCalledWith("organizations");
  });

  it("no guarda en el idioma incorrecto cuando falla la lectura de la organización", async () => {
    const { insert } = entorno("es", "es", "locale");
    const response = await crear({ name: "Paola" });
    expect(response.status).toBe(500);
    expect(insert).not.toHaveBeenCalled();
  });
});
