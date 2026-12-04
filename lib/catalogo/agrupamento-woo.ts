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
};

export function idPaiWoo(p: IdentidadeCatalogo): string | null {
  if (p.origem !== "woocommerce" || p.woo_parent_id == null) return null;
  const id = String(p.woo_parent_id);
  return /^[1-9]\d*$/.test(id) ? id : null;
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

export function paginarFichas(indice: readonly IndiceCatalogo[], pagina: number, limite: number) {
  const fichas = [...agruparFichas(indice)].map(([chave, linhas]) => ({
    chave,
    nome: linhas[0]?.woo_parent_nome?.trim() || linhas[0]!.nome,
    ativo: linhas.some((p) => p.ativo),
  }));
  fichas.sort((a, b) => Number(b.ativo) - Number(a.ativo) || a.nome.localeCompare(b.nome) || a.chave.localeCompare(b.chave));
  return { total: fichas.length, chaves: fichas.slice((pagina - 1) * limite, pagina * limite).map((f) => f.chave) };
}
