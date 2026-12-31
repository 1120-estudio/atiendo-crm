// @vitest-environment node
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";
import { POST } from "./route";
import { PATCH, DELETE } from "./[id]/route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

const ORG = "11111111-1111-4111-8111-111111111111";
const FOREIGN = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";
const params = { params: Promise.resolve({ id: ID }) };
function upload(file: File, titulo = "Catálogo", categoria = "catalogo") {
  const data = new FormData();
  data.append("file", file);
  data.append("titulo", titulo);
  data.append("categoria", categoria);
  data.append("organization_id", FOREIGN);
  data.append("ativo", "true");
  return new Request("http://localhost/api/v1/commercial-assets", { method:"POST",body:data }) as NextRequest;
}
function patch(value: unknown) {
  return { json: async()=>value } as unknown as NextRequest;
}

function adminMock(result: unknown = { nome_arquivo: "catalog.pdf", mime: "application/pdf", categoria: "catalogo", ativo: false }) {
  const insert = vi.fn();
  const storageUpload = vi.fn().mockResolvedValue({ error:null });
  const storageRemove = vi.fn().mockResolvedValue({ error:null });
  const bucket = { upload:storageUpload, remove:storageRemove };
  const update = vi.fn();
  const q = { select:vi.fn(), eq:vi.fn(), order:vi.fn(),
    insert, update, delete:vi.fn(), single:vi.fn().mockResolvedValue({ data:{ id:ID },error:null }),
    maybeSingle:vi.fn().mockResolvedValue({ data:result,error:null }), then:vi.fn((resolve) => resolve({ count:3,error:null })) };
  q.select.mockReturnValue(q); q.eq.mockReturnValue(q); q.order.mockReturnValue(q);
  insert.mockReturnValue(q); update.mockReturnValue(q); q.delete.mockReturnValue(q);
  vi.mocked(createAdminClient).mockReturnValue({ from:vi.fn().mockReturnValue(q),storage:{ from:vi.fn().mockReturnValue(bucket) } } as never);
  return { q,storageUpload,storageRemove };
}
beforeEach(()=>{
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({ok:true,user:{id:"admin",idioma:"es"},org:{orgId:ORG}} as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
});

describe("commercial assets entry points",()=>{
  it("requires manager before storage or reads",async()=>{
    vi.mocked(requireRole).mockResolvedValue({ok:false,response:new Response(null,{status:403})} as never);
    const file = new File(["%PDF-1.4\n%%EOF\n"],"catalog.pdf");
    expect((await POST(upload(file))).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith("manager",expect.objectContaining({resource:"commercial_assets"}));
    expect(createAdminClient).not.toHaveBeenCalled();
  });
  it("uploads private file under session organization and inactive regardless of external body",async()=>{
    const {q,storageUpload}=adminMock();
    const f = new File(["%PDF-1.4\n%%EOF\n"],"catalog.pdf",{type:"image/png"});
    expect((await POST(upload(f))).status).toBe(200);
    expect(storageUpload).toHaveBeenCalledWith(expect.stringMatching(new RegExp("^"+ORG+"/[0-9a-f-]+/catalog.pdf$")),expect.any(Uint8Array),{contentType:"application/pdf",upsert:false});
    expect(q.insert).toHaveBeenCalledWith(expect.objectContaining({ organization_id:ORG,ativo:false, mime:"application/pdf" }));
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({action:"commercial_asset.created",organizationId:ORG}));
  });
  it("rejects executable or deceptive file before any upload",async()=>{
    const {storageUpload}=adminMock();
    const f = new File(["<script>alert(1)</script>"],"qr.png",{type:"image/png"});
    expect((await POST(upload(f,"QR","pagamento"))).status).toBe(415);
    expect(storageUpload).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("approval is explicit; editing metadata always returns asset to inactive",async()=>{
    const {q}=adminMock();
    expect((await PATCH(patch({ ativo:true }),params)).status).toBe(200);
    expect(q.update).toHaveBeenCalledWith({ ativo:true });
    expect(q.eq).toHaveBeenCalledWith("organization_id",ORG);
    expect((await PATCH(patch({ titulo:"Nuevo catálogo",ativo:true }),params)).status).toBe(200);
    expect(q.update).toHaveBeenLastCalledWith({ titulo:"Nuevo catálogo",ativo:false });
    expect((await PATCH(patch({ organization_id:FOREIGN,ativo:true }),params)).status).toBe(422);
  });
  it("cannot remove foreign assets or approve nonexistent assets",async()=>{
    const {q,storageRemove}=adminMock(null);
    expect((await PATCH(patch({ativo:true}),params)).status).toBe(404);
    expect(q.update).not.toHaveBeenCalled();
    expect((await DELETE({} as NextRequest,params)).status).toBe(404);
    expect(q.eq).toHaveBeenCalledWith("organization_id",ORG);
    expect(storageRemove).not.toHaveBeenCalled();
  });
});
