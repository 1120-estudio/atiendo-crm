/** Variants keep their own sellable record. The catalog counts families, not SKUs. */
export type IdentidadeCatalogo = {
  id: string;
  origem: string;
  woo_parent_id?: number | string | null;
};

export type IndiceCatalogo = IdentidadeCatalogo & {
  nome: string;
  ativo: boolean;
  woo_parent_nome?: string | null;
  codigo?: string | null;
  marca?: string | null;
  categoria?: string | null;
  woo_parent_sku?: string | null;
};

export function idPaiWoo(p: IdentidadeCatalogo): string | null {
  if (p.origem !== "woocommerce" || p.woo_parent_id == null) return null;
  const id = String(p.woo_parent_id);
  return /^[1-9]\d*$/.test(id) ? id : null;
}

/** Área compartilhada da família Woo; nunca confundir com a pasta da variante. */
export function donoDaGaleriaPaiWoo(id: number | string): string {
  return `woo-parent-${id}`;
}

export function galeriaDoPaiWoo<T extends IdentidadeCatalogo & {
  woo_parent_fotos?: string[] | null;
  woo_seen_at?: string | null;
}>(variantes: readonly T[]): string[] {
  let maisRecente: T | undefined;
  for (const variante of variantes) {
    if (!idPaiWoo(variante) || !Array.isArray(variante.woo_parent_fotos)) continue;
    if (!maisRecente || (variante.woo_seen_at ?? "") > (maisRecente.woo_seen_at ?? "")) maisRecente = variante;
  }
  return [...new Set(maisRecente?.woo_parent_fotos ?? [])];
}

export function chaveDaFicha(p: IdentidadeCatalogo): string {
  const pai = idPaiWoo(p);
  return pai ? `woo:${pai}` : `produto:${p.id}`;
}

export function agruparFichas<T extends IdentidadeCatalogo>(produtos: readonly T[]): Map<string, T[]> {
  const fichas = new Map<string, T[]>();
  for (const p of produtos) {
    const chave = chaveDaFicha(p);
    const linhas = fichas.get(chave);
    if (linhas) linhas.push(p);
    else fichas.set(chave, [p]);
  }
  return fichas;
}

export function validarBuscaCatalogo(valor: unknown): string {
  return typeof valor === "string" ? valor.slice(0, 200).trim() : "";
}

export function urlDoCatalogo(busca = "", pagina = 1): string {
  const params = new URLSearchParams();
  if (busca) params.set("q", busca);
  if (pagina > 1) params.set("page", String(pagina));
  return params.size ? `/app/products?${params}` : "/app/products";
}

function normalizar(valor: string | null | undefined): string {
  return (valor ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export function paginarFichas(indice: readonly IndiceCatalogo[], pagina: number, limite: number, busca = "") {
  const q = normalizar(validarBuscaCatalogo(busca));
  const termos = q.split(/\s+/);
  const fichas = [...agruparFichas(indice)].flatMap(([chave, linhas]) => {
    let relevancia = 0;
    if (q) {
      for (const p of linhas) {
        const codigos = [p.codigo, p.woo_parent_sku].map(normalizar);
        const nomes = [p.nome, p.woo_parent_nome].map(normalizar);
        const campos = [...codigos, ...nomes, normalizar(p.marca), normalizar(p.categoria)];
        const pontos = codigos.includes(q) ? 3 : nomes.some((nome) => nome.includes(q)) ? 2 :
          termos.every((termo) => campos.some((campo) => campo.includes(termo))) ? 1 : 0;
        relevancia = Math.max(relevancia, pontos);
        if (relevancia === 3) break;
      }
      if (!relevancia) return [];
    }
    return [{
      chave,
      nome: linhas[0]!.woo_parent_nome?.trim() || linhas[0]!.nome,
      ativo: linhas.some((p) => p.ativo),
      relevancia,
    }];
  });
  fichas.sort((a, b) => b.relevancia - a.relevancia || Number(b.ativo) - Number(a.ativo) ||
    a.nome.localeCompare(b.nome) || a.chave.localeCompare(b.chave));
  const total = fichas.length;
  const paginaValida = Math.min(pagina, Math.max(1, Math.ceil(total / limite)));
  return { total, chaves: fichas.slice((paginaValida - 1) * limite, paginaValida * limite).map((f) => f.chave) };
}
