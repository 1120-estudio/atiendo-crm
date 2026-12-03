import { extFromMime } from "@/lib/messaging/media/types";
import type { OutboundMedia } from "../types";
import type { ZernioCredentials } from "./credentials";

// Zernio aplica ~4,5 MB ao multipart inteiro. Para arquivos maiores, o
// presign permite enviar direto ao storage, sem o limite do corpo da API.
const MAX_DIRECT_BYTES = 4_000_000;

function httpsUrl(value: unknown): string {
  if (typeof value === "string" && URL.canParse(value)) {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return value;
  }
  throw new Error("zernio_media_upload_failed: invalid_upload_response");
}

async function uploadRequest(
  stage: "direct" | "presign" | "put",
  url: string,
  init: RequestInit,
): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(stage === "put" ? 60_000 : 20_000),
  }).catch(() => {
    throw new Error(`zernio_media_upload_failed: ${stage} network_error`);
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`zernio_media_upload_failed: ${stage} HTTP ${res.status}`);
  }
  return res;
}

export async function uploadZernioAttachment(
  creds: ZernioCredentials,
  media: OutboundMedia,
  loadFile: () => Promise<Blob>,
): Promise<string> {
  const file = await loadFile();
  if (file.size === 0) throw new Error("zernio_media_upload_failed: empty_file");

  const mime = media.mime.split(";")[0]?.trim().toLowerCase();
  const contentType = (!mime || mime === "application/octet-stream" ? file.type : mime)
    || "application/octet-stream";
  const filename = media.filename || `attachment.${extFromMime(contentType)}`;
  const headers = { Authorization: `Bearer ${creds.apiKey}` };
  const base = `${creds.baseUrl}/v1/media`;

  if (file.size <= MAX_DIRECT_BYTES) {
    const body = new FormData();
    body.append("file", file.slice(0, file.size, contentType), filename);
    const res = await uploadRequest("direct", `${base}/upload-direct`, { method: "POST", headers, body });
    const json: { url?: unknown } | null = await res.json().catch(() => null);
    return httpsUrl(json?.url);
  }

  const res = await uploadRequest("presign", `${base}/presign`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ filename, contentType, size: file.size }),
  });
  const json: { uploadUrl?: unknown; publicUrl?: unknown } | null = await res.json().catch(() => null);
  const uploadUrl = httpsUrl(json?.uploadUrl);
  const publicUrl = httpsUrl(json?.publicUrl);
  await uploadRequest("put", uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: file,
  });
  return publicUrl;
}
