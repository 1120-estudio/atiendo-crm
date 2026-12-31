// Node-only: shared by Next server routes and standalone tsx workers.
// The node:* dependencies (direct or transitive) prevent client bundling;
// Next's special server-only marker is not loadable by the standalone worker.
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { Readable } from "node:stream";
import { ipEhEspecial, assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";

/** Redirects are refused so credentials cannot be forwarded to another host. */
export async function buscarSeguro(url: string, authorization?: string, deadline?: AbortSignal): Promise<Response> {
  assertSafeOutboundUrl(url);
  const u = new URL(url);
  if (u.protocol !== "https:" || u.username || u.password) throw new Error("url_invalida");
  // For on-demand reads pin the validated address at the actual TLS connection,
  // rather than resolving again after the SSRF check (DNS rebinding).
  if (deadline) {
    deadline.throwIfAborted();
    const addresses = await lookup(u.hostname, { all: true });
    if (addresses.length === 0 || addresses.some(a => ipEhEspecial(a.address))) throw new Error("unsafe_url:private_ip");
    // Prefer an IPv4 endpoint with an unambiguous public-address check.
    // Do not connect to IPv4-mapped IPv6 or IPv6-only addresses via this path.
    const selected = addresses.find(a => a.family === 4);
    if (!selected) throw new Error("unsafe_url:no_ipv4");
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(15000)]);
    return await new Promise<Response>((resolve, reject) => {
      const req = request(u, {
        method: "GET", agent: false, family: selected.family, signal,
        lookup: (_hostname, _options, callback) => callback(null, selected.address, selected.family),
        headers: { "Accept-Encoding": "identity", ...(authorization ? { Authorization: authorization } : {}) },
      }, res => {
        const status = res.statusCode ?? 500;
        if (status < 200 || status >= 300) {
          res.destroy();
          reject(new Error(`woocommerce_http_${status}`));
          return;
        }
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) for (const item of value) headers.append(key, item);
          else if (value !== undefined) headers.set(key, value);
        }
        resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers }));
      });
      req.once("error", reject);
      req.end();
    });
  }
  await assertDestinoResolvidoSeguro(u.hostname);
  const response = await fetch(u, {
    headers: authorization ? { Authorization: authorization } : {},
    redirect: "error", signal: AbortSignal.timeout(15000), cache: "no-store",
  });
  if (!response.ok) throw new Error(`woocommerce_http_${response.status}`);
  return response;
}
export async function jsonLimitado(response: Response, max = 8 * 1024 * 1024): Promise<unknown> {
  if (!response.body) throw new Error("resposta_vazia");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw new Error("resposta_muito_grande");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
