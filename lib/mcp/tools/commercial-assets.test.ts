import { describe, expect, it, vi } from "vitest";
import type { McpContext } from "../types";
import { crmSearchCommercialAssets } from "./commercial-assets";

describe("crm_search_commercial_assets", () => {
  it("filtra organização/ativo e devolve referências, nunca caminhos ou URLs", async () => {
    const row = { id: "catalog-id", titulo: "Catálogo geral", descricao: "Equipos", categoria: "catalogo", nome_arquivo: "catalogo.pdf", mime: "application/pdf", size_bytes: 100, ativo: true, path: "privado", url: "https://secret.invalid" };
    const result = { data:[row], error:null };
    const q = { select: vi.fn(), eq: vi.fn(), order: vi.fn(), limit: vi.fn().mockResolvedValue(result) };
    q.select.mockReturnValue(q); q.eq.mockReturnValue(q); q.order.mockReturnValue(q);
    const supabase = { from:vi.fn().mockReturnValue(q) };
    const output = await crmSearchCommercialAssets.handler({ termo:"catálogo", limite:5 },{ organizationId:"org-a",supabase } as unknown as McpContext);
    expect(supabase.from).toHaveBeenCalledWith("commercial_assets");
    expect(q.eq).toHaveBeenCalledWith("organization_id","org-a");
    expect(q.eq).toHaveBeenCalledWith("ativo",true);
    expect(output).toMatchObject({ arquivos:[{ id:row.id, titulo:row.titulo }] });
    expect(JSON.stringify(output)).not.toContain("secret.invalid");
    expect(JSON.stringify(output)).not.toContain("privado");
  });
});
