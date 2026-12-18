import { solicitaFoto } from './pedido-de-foto';

const optIn = 'Para pedidos explícitos de fotos de varios diseños, envía una foto por cada diseño.';
export const MAX_PRODUTOS_COM_FOTO = 3;

export function permiteFotosDeVariosProdutos(prompt: string | undefined): boolean {
  return (prompt ?? '').split(/\r?\n/u).some(line => line.trim() === optIn);
}

export function orientaFotosDeVariosProdutos(prompt: string | undefined): string | undefined {
  if (!permiteFotosDeVariosProdutos(prompt)) return prompt;
  return prompt + '\n\nSi piden expresamente fotos de 2 o 3 diseños ya identificados, busca cada diseño en el catálogo y llama send_message UNA vez con produtos_codigos (los códigos devueltos por la búsqueda), sin pedir códigos al cliente. Usa una leyenda breve sin anunciar que ya enviaste todas las imágenes. Si la herramienta no confirma los adjuntos, no digas que se enviaron.';
}

export function validaSelecaoDeFotos(input: {
  habilitada: boolean;
  pedido: string;
  codigos: readonly string[];
  restantes: number;
}): string[] | undefined {
  if (!input.habilitada || !solicitaFoto(input.pedido)) return undefined;
  const codigos = input.codigos.map(codigo => codigo.trim());
  if (
    codigos.length < 2 || codigos.length > MAX_PRODUTOS_COM_FOTO ||
    codigos.length > input.restantes || codigos.some(codigo => !codigo) ||
    new Set(codigos.map(codigo => codigo.toLowerCase())).size !== codigos.length
  ) return undefined;
  return codigos;
}

/** Afirmar que uma foto acompanha a mensagem exige um anexo de verdade. */
export function afirmaFotoPresente(legenda: string): boolean {
  const texto = legenda.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return /\b(?:est[ae]s? (?:es|son)|aqui (?:va|van)|te dejo) (?:la[s]? |una[s]? )?(?:fotos?|imagenes?)\b/u.test(texto);
}

export async function selecionaUmaFotoPorProduto<T extends { storagePath: string }>(
  codigos: readonly string[],
  preparar: (codigo: string) => Promise<readonly T[]>,
  jaEnviadas: ReadonlySet<string>,
): Promise<{ fotos: T[]; pendentes: string[] }> {
  const usados = new Set(jaEnviadas);
  const fotos: T[] = [];
  const pendentes: string[] = [];
  for (const codigo of codigos) {
    const foto = (await preparar(codigo)).find(item => !usados.has(item.storagePath));
    if (!foto) {
      pendentes.push(codigo);
      continue;
    }
    usados.add(foto.storagePath);
    fotos.push(foto);
  }
  return { fotos, pendentes };
}
