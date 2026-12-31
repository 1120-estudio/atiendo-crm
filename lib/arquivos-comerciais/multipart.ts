/** Read at most maxBytes of the raw multipart envelope before parsing formData.
 * Content-Length is an early rejection, not the authority (chunked/false
 * headers are possible). The reader is canceled as soon as the cap is crossed. */
export async function lerMultipartLimitado(req: Request, maxBytes: number): Promise<
  { ok: true; form: FormData } | { ok: false; reason: "too_large" | "invalid" }
> {
  const length = req.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) return { ok: false, reason: "invalid" };
    if (Number(length) > maxBytes) return { ok: false, reason: "too_large" };
  }
  const contentType = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(contentType) || !req.body) return { ok: false, reason: "invalid" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        // Not awaiting cancellation avoids hanging if a malicious sender keeps
        // the external connection open while the server rejects the upload.
        void reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const parsed = new Request(req.url, { method: "POST", headers: { "content-type": contentType }, body: bytes.buffer });
    return { ok: true, form: await parsed.formData() };
  } catch {
    void reader.cancel().catch(() => undefined);
    return { ok: false, reason: "invalid" };
  } finally {
    reader.releaseLock();
  }
}
