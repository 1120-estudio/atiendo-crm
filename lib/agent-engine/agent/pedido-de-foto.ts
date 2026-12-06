/** Regras de foto baseadas no pedido atual, nunca no histórico antigo. */
function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const FOTO = /\b(?:fotos?|fotografias?|imagen(?:es)?|imagens|imagem)\b/;

/** Detecta um pedido de mídia, inclusive para resolver o SKU do turno. */
export function solicitaFoto(pedido: string): boolean {
  const texto = normalizar(pedido);
  if (!FOTO.test(texto)) return false;
  // Conservador: com negação, o modelo deve resolver a intenção pelo campo
  // explícito. A heurística nunca transforma uma recusa em autorização.
  if (/\b(?:no|nao)\b/.test(texto)) return false;
  return /\b(?:reenviame|reenvia|reenviar(?:me|nos)?|reenvie|enviame|envianos|mandame|mandanos|pasame|comparteme|envia|envias|envie|manda|mandas|mande|enviar(?:me|nos)?|mandar(?:me|nos)?|pasar|compartir|mostrar(?:me)?|muestrame|ver)\b/.test(texto)
    || /\b(?:quiero|quero|necesito|preciso)\s+(?:(?:una|unas|la|las|uma|umas|a|as)\s+)?(?:fotos?|fotografias?|imagen(?:es)?|imagens|imagem)\b/.test(texto);
}

/** Só um pedido inequívoco da mesma imagem autoriza ignorar o histórico. */
export function solicitaReenvioDaMesmaFoto(pedido: string): boolean {
  const texto = normalizar(pedido);
  if (!FOTO.test(texto) || /\b(?:no|nao|nunca|sin|sem)\b/.test(texto)) return false;
  // Em pedidos mistos, preferir não repetir a mídia já entregue.
  if (/\b(?:otr[ao]s?|outr[ao]s?|diferentes?|distint[ao]s?|(?:mas|mais)\s+(?:fotos?|fotografias?|imagen(?:es)?|imagens)|(?:vistas?|angulos?)\s+(?:nuev[ao]s?|nov[ao]s?))\b/.test(texto.replace(/\botra vez\b/g, ''))) return false;
  const mesma = /\b(?:mism[ao]s?|mesm[ao]s?)\s+(?:fotos?|fotografias?|imagen(?:es)?|imagens|imagem)\b/;
  return solicitaFoto(texto) && (mesma.test(texto) || /\b(?:reenviame|reenvia|reenviar(?:me|nos)?|reenvie|otra vez|de nuevo|de novo|novamente)\b/.test(texto));
}

const FOTOS_PLURAIS = '(?:fotos|fotografias|imagenes|imagens)';
const ARTIGO = '(?:l[ao]s|[ao]s|unas|umas)';
const MAIS_FOTOS = `(?:(?:(?:mas|mais|otras|outras|todas)(?: ${ARTIGO})?|restantes) ${FOTOS_PLURAIS}|${FOTOS_PLURAIS} (?:restantes|adicionales|adicionais|diferentes))`;
const PEDIR = '(?:mand(?:a(?:me|nos|r(?:me|nos)?|s)?|e(?:me|nos)?)|envi(?:a(?:me|nos|r(?:me|nos)?|s)?|e(?:me|nos)?)|pas(?:a(?:me|nos|r(?:me|nos)?|s)?|e(?:me|nos)?)|compart(?:e(?:me|nos)?|ir(?:me|nos)?)|mostr(?:a(?:me|nos|r(?:me|nos)?|s)?|e(?:me|nos)?)|muestra(?:me|nos)?|ver)';
const PREFIJO_PEDIDO = `(?:(?:me |nos )?(?:(?:puedes|puede|podes|podrias|pode|poderia) (?:me |nos )?)?${PEDIR} |(?:quiero|quisiera|necesito|quero|gostaria de|preciso(?: de)?) (?:${PEDIR} )?|(?:puedo|posso) ver )`;
const ANCLA_PEDIDO = new RegExp(`^${PREFIJO_PEDIDO}(?:${ARTIGO} )?`, 'u');
const MAIS_NO_INICIO = new RegExp(`^${MAIS_FOTOS}\\b`, 'u');
const FOTOS_NO_INICIO = new RegExp(`^${FOTOS_PLURAIS}\\b`, 'u');
const PERGUNTA_DE_DISPONIBILIDADE = new RegExp(`^(?:(?:y|e) )?(?:(?:hay|tiene[sn]?|tene[sn]|tem|tienen) )?(?:${ARTIGO} )?${MAIS_FOTOS}(?: (?:de|del|da|do|deste|desta|desse|dessa) .+)?(?: por favor)?$`, 'u');
const VER_ARTICULO_CON_FOTOS = new RegExp(`^(?:quiero|quisiera|quero|gostaria de) ver (?:el|la|ese|esa|o|a|esse|essa) [\\p{L}\\d -]{1,60} (?:con|com) ${FOTOS_PLURAIS} (?:reales|reais|distintas|diferentes)$`, 'u');

/** O teto de galeria exige um pedido atual e direto, não apenas a menção a mais fotos. */
export function solicitaGaleriaAdicional(pedido: string, fotosJaEnviadas: number): boolean {
  // Separar pedidos independentes permite «No me mandés las mismas, mandame más fotos».
  return normalizar(pedido).split(/[,.!?¿¡;:\n]+/).some(parte => {
    const frase = parte.trim().replace(/\s+/g, ' ').replace(/^(?:por favor |porfa )/, '');
    if (!frase || /\b(?:no|nao|nunca)\b/.test(frase) || solicitaReenvioDaMesmaFoto(frase)) return false;
    if (PERGUNTA_DE_DISPONIBILIDADE.test(frase)) return true;
    if (fotosJaEnviadas > 0 && VER_ARTICULO_CON_FOTOS.test(frase)) return true;
    const prefixo = ANCLA_PEDIDO.exec(frase);
    if (!prefixo) return false;
    const complemento = frase.slice(prefixo[0].length);
    if (MAIS_NO_INICIO.test(complemento)) return true;
    return fotosJaEnviadas > 0 && FOTOS_NO_INICIO.test(complemento)
      && !/^\w+ (?:para|en) (?:guardar|almacenar|imprimir)\b/.test(complemento);
  });
}

/** Veta uma promessa concreta de foto quando não há foto preparada para enviar. */
export function prometeFotoSemAnexo(body: string, pedido: string, fotos: number): boolean {
  if (fotos > 0) return false;
  const texto = normalizar(body);
  if (!FOTO.test(texto) && !FOTO.test(normalizar(pedido))) return false;
  // Oferecer para depois ou explicar uma impossibilidade não afirma envio.
  if (/\b(?:si quieres|si queres|se quiser|puedo|podria|posso)\b/.test(texto)) return false;
  if (/\b(?:no|nao)\s+(?:(?:te|lhe|la|las|a|as)\s+){0,3}(?:reenvio|reenviando|reenviei|envio|mando|adjunto|comparto|paso|enviei|mandei|anexei)\b/.test(texto)) return false;
  return /\b(?:te|le|les|lhe)\s+(?:(?:la|las|lo|a|as)\s+)?(?:reenvio|reenviando|reenviamos|reenviei|envio|mando|adjunto|comparto|paso|envie|mande|enviei|mandei)\b/.test(texto)
    || /\b(?:adjunto|anexo|anexei|compartilho)\b/.test(texto)
    || /\b(?:reenvio|envio|mando|comparto|paso)\s+(?:(?:una|la|las|unas|a|as|uma)\s+)?(?:fotos?|imagen(?:es)?|imagens|imagem)\b/.test(texto)
    || /\b(?:voy a|vou)\s+(?:reenviar|enviar|mandar|adjuntar|compartir|anexar)\b/.test(texto)
    || /\baqui\s+(?:tienes|tenes|esta|estan|vai|tem)\b/.test(texto);
}

