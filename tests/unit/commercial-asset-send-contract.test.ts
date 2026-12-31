import { describe, expect, it } from "vitest";
import { corpoDoEnvio } from "@/lib/agent-engine/edge/crm/send-message";
import { readFileSync } from "node:fs";

const base = { tenantId:"org",leadId:"lead",jobId:"job",seq:1,conversationId:"conv",body:"Aquí tienes." };
describe("commercial asset attachment reaches normal channel handler",()=>{
  it.each([
    ["application/pdf","document"],
    ["image/png","image"],
    ["video/mp4","video"],
    ["text/plain","document"],
  ] as const)("passes %s as %s with commercial id for receipt reconciliation",(mime,type)=>{
    expect(corpoDoEnvio({...base,media:{storagePath:"org/conv/asset",mime,commercialAssetId:"asset-id"}},"key")).toMatchObject({
      type,media_mime:mime,media_storage_path:"org/conv/asset",metadata:{idempotency_key:"key",commercial_asset_id:"asset-id"},
    });
  });
  it("normal text and product photos preserve previous behavior",()=>{
    expect(corpoDoEnvio(base,"key").type).toBe("text");
    expect(corpoDoEnvio({...base,media:{storagePath:"photo",mime:"image/jpeg",catalogProductCode:"SKU"}},"key")).toMatchObject({type:"image",metadata:{catalog_product_code:"SKU"}});
  });
  it("library media is attached inside the before-send guardrail, and success receipt checks actual asset id",()=>{
    const code = readFileSync("lib/agent-engine/agent/inbound-turn.ts","utf8");
    const send = code.slice(code.indexOf("send_message: tool({"),code.indexOf("update_lead_state: tool({",code.indexOf("send_message: tool({")));
    expect(send.indexOf("prepararArquivoComercial(")).toBeLessThan(send.indexOf("send: (finalBody: string) =>"));
    expect(send.indexOf("arquivoContinuaAprovado(")).toBeGreaterThan(send.indexOf("send: (finalBody: string) =>"));
    expect(send.indexOf("arquivoContinuaAprovado(")).toBeLessThan(send.indexOf("runBeforeSend(beforeSendArgs)"));
    expect(send).toContain("metadata->>'commercial_asset_id'=$4 and status in ('sent','delivered','read')");
    expect(send).toContain("arquivosEncontrados.has(arquivoId)");
  });
});
