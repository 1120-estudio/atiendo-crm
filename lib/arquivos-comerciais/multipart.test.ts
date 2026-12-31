// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { lerMultipartLimitado } from "./multipart";
const url = "http://localhost/api/v1/commercial-assets";

describe("multipart bounded before buffering", () => {
  it("accepts a real multipart file below the cap", async () => {
    const body = new FormData();
    body.set("file", new File(["%PDF-1.4\n%%EOF\n"], "catalogue.pdf"));
    body.set("titulo","Catálogo");
    const r = await lerMultipartLimitado(new Request(url,{method:"POST",body}), 4096);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.form.get("titulo")).toBe("Catálogo");
      expect((r.form.get("file") as File).name).toBe("catalogue.pdf");
    }
  });
  it.each([undefined,"1"])("stops chunked/false length (%s) before parsing",async length=>{
    const cancel = vi.fn();
    let chunks=0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { chunks++; controller.enqueue(new Uint8Array(8)); },
      cancel,
    });
    const req = { url, headers: new Headers({"content-type":"multipart/form-data; boundary=x",...(length ? {"content-length":length} : {})}), body:stream } as Request;
    expect(await lerMultipartLimitado(req, 12)).toEqual({ok:false,reason:"too_large"});
    expect(cancel).toHaveBeenCalled();
    expect(chunks).toBeLessThanOrEqual(3);
  });
  it("rejects oversized declared length before consuming the stream",async()=>{
    const reader = vi.fn();
    const req = { url, headers:new Headers({"content-type":"multipart/form-data; boundary=x","content-length":"999"}), body:{ getReader:reader } } as unknown as Request;
    expect(await lerMultipartLimitado(req,20)).toEqual({ok:false,reason:"too_large"});
    expect(reader).not.toHaveBeenCalled();
  });
  it("rejects non multipart content",async()=>{
    expect(await lerMultipartLimitado(new Request(url,{method:"POST",body:"x"}),1024)).toEqual({ok:false,reason:"invalid"});
  });
});
