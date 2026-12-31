import { z } from "zod";
import { farejarTipo } from "@/lib/branding/logo-arquivo";
import { normalizar } from "@/lib/catalogo/busca";

export const BUCKET_ARQUIVOS_COMERCIAIS = "commercial-assets";
export const COMMERCIAL_ASSET_TOOL = "crm_search_commercial_assets";
export const TAMANHO_MAXIMO_ARQUIVO = 50 * 1024 * 1024;
export const CATEGORIAS = ["catalogo", "pagamento", "ficha_tecnica", "outro"] as const;
export const METADADOS_ARQUIVO = z.object({
  titulo: z.string().trim().min(2).max(120),
  descricao: z.string().trim().max(600).default(""),
  categoria: z.enum(CATEGORIAS),
});
export type CategoriaArquivo = (typeof CATEGORIAS)[number];

const EXTENSOES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "video/mp4": "mp4",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
} as const;
export type MimeArquivo = keyof typeof EXTENSOES;
export const ARQUIVOS_MIMES = Object.keys(EXTENSOES);
export const COLUNAS_ARQUIVO = "id,titulo,descricao,categoria,mime,size_bytes,nome_arquivo,ativo,created_at";
export type ArquivoComercial = z.infer<typeof METADADOS_ARQUIVO> & {
  id: string;
  mime: MimeArquivo;
  size_bytes: number;
  nome_arquivo: string;
  ativo: boolean;
  created_at: string;
};

export function limiteArquivo(mime: MimeArquivo): number {
  if (mime.startsWith("image/")) return 5_000_000;
  if (mime === "video/mp4") return 16_000_000;
  if (mime.startsWith("text/")) return 2_000_000;
  return TAMANHO_MAXIMO_ARQUIVO;
}

export function mimeArquivoValido(mime: string): mime is MimeArquivo {
  return Object.prototype.hasOwnProperty.call(EXTENSOES, mime);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/** O tipo vem dos bytes, não do Content-Type enviado pelo navegador.
 * Não aceita SVG/HTML, executáveis, ZIP ou documentos com macros.
 * Validação de contêiner não é antivírus nem prova de codec de vídeo. */
export function farejarArquivo(bytes: Uint8Array, fileName: string): MimeArquivo | null {
  const foto = farejarTipo(bytes);
  if (foto) return foto;
  if (bytes.length > 8 && ascii(bytes, 0, 5) === "%PDF-" &&
      /%%EOF\s*$/.test(ascii(bytes, Math.max(0, bytes.length - 1024), bytes.length))) {
    return "application/pdf";
  }
  if (bytes.length >= 24 && ascii(bytes, 4, 8) === "ftyp") {
    const tamanho = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    const marcas = ascii(bytes, 8, Math.min(tamanho, 128));
    if (tamanho >= 16 && tamanho <= bytes.length && /(isom|iso[2-9]|mp4[12]|avc1|MSNV|M4V )/.test(marcas)) return "video/mp4";
  }
  if (/\.(txt|csv)$/i.test(fileName) && bytes.length <= 2_000_000) {
    try {
      const texto = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (texto.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(texto) &&
          !/<\s*(?:!doctype|\?xml|html|svg|script|iframe)\b/i.test(texto)) {
        return /\.csv$/i.test(fileName) ? "text/csv" : "text/plain";
      }
    } catch { /* texto inválido */ }
  }
  return null;
}

export function nomeSeguro(nome: string, mime: MimeArquivo): string {
  const base = nome.replace(/\.[^.]*$/, "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 100) || "arquivo";
  return `${base}.${EXTENSOES[mime]}`;
}

/** Gere caminhos no servidor. Não há campo path gravável em nenhuma linha. */
export function caminhoArquivo(org: string, id: string, nome: string, mime: MimeArquivo): string | null {
  if (!z.uuid().safeParse(org).success || !z.uuid().safeParse(id).success ||
      !mimeArquivoValido(mime) || nomeSeguro(nome, mime) !== nome) return null;
  return `${org}/${id}/${nome}`;
}

export function pedidoDePagamento(pedido: string): boolean {
  return /\b(?:qr|pagar|pago|pagamento|payment|sinpe|pix|transferencia|transferir|deposito|depositar|cuenta bancaria|conta bancaria|medio de pago|forma de pago|forma de pagamento|como pago|como pagar)\b/.test(normalizar(pedido));
}

/** Confirma que há pedido atual de instruções de pagamento, não mera menção
 * de que já pagou. O termo de busca pode ser curto; o envio exige o pedido. */
export function solicitaDadosPagamento(pedido: string): boolean {
  const texto = normalizar(pedido);
  if (!pedidoDePagamento(texto)) return false;
  if (/\b(?:ya pague|ja paguei|pago realizado|pago confirmado|comprobante|comprovante|recibo|ya hice|ja fiz)\b/.test(texto) &&
      !/\b(?:qr|sinpe|pix|cuenta bancaria|conta bancaria|datos de pago|dados de pagamento|medio de pago)\b/.test(texto)) return false;
  return /^(?:qr|pago|sinpe|pix|transferencia|cuenta bancaria)$/.test(texto) ||
    /\b(?:como|cual|qual|enviame|envia|enviar|mandame|manda|mande|pasame|pasa|passe|passa|dame|comparteme|quero|quiero|necesito|preciso|puedo|puede|posso|pode|me da|me das|me envia|me manda|numero|codigo|dados|datos)\b/.test(texto);
}

/** Sólo una afirmación de entrega/adjunto, no una oferta o una pregunta. */
export function afirmaArquivoSemAnexo(body: string): boolean {
  return /\b(?:te envio|le envio|te envie|le envie|te mande|le mande|te mando|le mando|te adjunto|le adjunto|te comparto|le comparto|adjunto|segue|enviei|mandei|enviado|enviada|aqui tienes|aqui tiene|aqui esta)\b.{0,65}\b(?:catalogos?|pdf|codigo qr|qr|ficha tecnica)\b/.test(normalizar(body));
}

const RUIDO = new Set(["me", "por", "favor", "dame", "mande", "envia", "enviar", "enviame", "envie", "el", "la", "los", "las", "un", "una", "de", "do", "da", "del", "para", "o", "a", "que", "quero", "quiero", "puedes", "pode"]);
const CATEGORIAS_BUSCA: Record<CategoriaArquivo, string> = {
  catalogo: "catalogo catalogos brochure folleto pdf",
  pagamento: "pagamento pago pagar qr pix sinpe transferencia cuenta bancaria banco deposito",
  ficha_tecnica: "ficha tecnica fichas tecnicas especificaciones manual",
  outro: "",
};
/** Sólo devuelve candidatos que coinciden; sin enlaces ni rutas ni contenido. */
export function selecionarArquivos<T extends Pick<ArquivoComercial, "titulo" | "descricao" | "categoria" | "nome_arquivo" | "ativo">>(
  arquivos: readonly T[], termo: string, limite: number,
): T[] {
  const tokens = [...new Set(normalizar(termo).split(" ").filter(t => t && !RUIDO.has(t)))];
  if (!tokens.length) return [];
  return arquivos.filter(a => a.ativo && (a.categoria !== "pagamento" || pedidoDePagamento(termo)))
    .map((a) => {
      const nome = normalizar(a.titulo + " " + a.nome_arquivo);
      const texto = nome + " " + normalizar(a.descricao) + " " + CATEGORIAS_BUSCA[a.categoria];
      const palavras = new Set(texto.split(" "));
      const corresponde = tokens.every(t => palavras.has(t));
      return { a, nota: corresponde ? tokens.filter(t => nome.split(" ").includes(t)).length + 1 : 0 };
    }).filter(x => x.nota > 0).sort((a,b) => b.nota-a.nota).slice(0,limite).map(x => x.a);
}
