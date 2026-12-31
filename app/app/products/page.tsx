import Link from "next/link";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { agruparFichas, donoDaGaleriaPaiWoo, galeriaDoPaiWoo, idPaiWoo, paginarFichas, urlDoCatalogo, validarBuscaCatalogo, type IndiceCatalogo } from "@/lib/catalogo/agrupamento-woo";
import { BUCKET_DAS_FOTOS, fotoPertenceAoProduto } from "@/lib/catalogo/fotos";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { traduzir } from "@/lib/i18n/dicionario";
import { COLUNAS_DO_PRODUTO, type Produto } from "@/lib/schemas/produtos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { ProdutosClient } from "./_client";
import { ConexaoWooCommerce } from "./_woocommerce";
import { abrirWooLive, conexaoWooLive, erroWooLive, procurarWooLive } from "@/lib/woocommerce/live";
import { tituloNoIdiomaDaInstalacao } from "@/lib/i18n/idiomaDaInstalacao";

export const dynamic = "force-dynamic";
export const metadata = { title: tituloNoIdiomaDaInstalacao("Produtos") };

/**
 * O CATÁLOGO DA LOJA — onde o preço que a IA responde é cadastrado.
 *
 * ─── Por que esta tela precisa existir ───────────────────────────────────
 *
 * A ferramenta `crm_search_products` já vinha ligada em todo agente novo, e
 * lia uma tabela que ninguém nunca preencheu. O efeito não era silêncio: era o
 * agente respondendo "não tenho nada com esse nome no catálogo" para uma loja
 * com o estoque cheio. Ferramenta que devolve vazio para 100% das lojas é pior
 * que ferramenta ausente — ela mente com autoridade.
 *
 * ─── Quem pode o quê ─────────────────────────────────────────────────────
 *
 * `viewer` VÊ o catálogo: saber quanto custa é informação de operação, e quem
 * atende precisa dela. Cadastrar e alterar preço é `manager`, e a rota cobra de
 * novo — a tela esconder o botão é cortesia, não autorização.
 */
export default async function ProdutosPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string | string[] }> }) {
  const query = await searchParams;
  const busca = validarBuscaCatalogo(query.q);
  const paginaSolicitada = Math.max(1, Math.min(100000, Math.floor(Number(query.page)) || 1));
  const porPagina = 100;
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const podeEditar =
    (user.is_platform_admin && !user.support) || ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;

  const admin = createAdminClient();
  // This guarded page only reads the trusted organization's connection. Local
  // imported rows remain for rollback, but aren't presented as the live shop.
  const live = await conexaoWooLive(admin, activeOrg.orgId);
  if (live) {
    let resultado: Awaited<ReturnType<typeof procurarWooLive>> | ReturnType<typeof erroWooLive> | undefined;
    if (busca) {
      try {
        const { get, currency } = await abrirWooLive(admin, activeOrg.orgId, live);
        resultado = await procurarWooLive(get, currency, { termo: busca, limite: 20, somente_disponiveis: false });
      } catch { resultado = erroWooLive(); }
    }
    return <main className="mx-auto max-w-5xl space-y-4 p-6">
      <h1 className="text-2xl font-semibold">{t("Produtos")} · WooCommerce</h1>
      <p>{t("Catálogo ao vivo: os produtos são administrados no WooCommerce. Não são armazenadas cópias no Orbit.")}</p>
      {podeEditar && <ConexaoWooCommerce />}
      {!live.enabled && <p role="status">{t("Conexão pausada. Preços e disponibilidade não serão confirmados.")}</p>}
      <form action="/app/products" method="get" className="flex flex-wrap items-end gap-2">
        <label className="min-w-60 flex-1">{t("Buscar no WooCommerce")}<input name="q" defaultValue={busca || ""} required minLength={2} className="block w-full rounded-md border p-2" /></label>
        <button className="rounded-md border px-4 py-2" type="submit">{t("Buscar")}</button>
      </form>
      {resultado && <>
        <p role="status" className="text-sm">{resultado.mensagem}</p>
        <ul className="divide-y rounded-lg border">
          {resultado.produtos.map(p => <li key={p.codigo} className="space-y-1 p-4">
            <p className="font-medium">{p.nome} {p.sku ? `· ${p.sku}` : ""}</p>
            <p>{p.preco} · {p.disponivel ? t("Disponível") : t("Indisponível")}</p>
            {p.fotos || p.videos ? <p className="text-sm">{p.fotos ?? 0} {t("Fotos")} · {p.videos ?? 0} {t("Vídeos")}</p> : null}
          </li>)}
        </ul>
      </>}
    </main>;
  }

  const supabase = await createClient();
  const moeda = await moedaDaOrganizacao(supabase, activeOrg.orgId);
  const indice: IndiceCatalogo[] = [];
  const lote = 500;
  const colunasIndice = "id, origem, nome, ativo, woo_parent_id, woo_parent_nome:ficha_woocommerce->parent->>name" +
    (busca ? ", codigo, marca, categoria, woo_parent_sku:ficha_woocommerce->parent->>sku" : "");
  // Page product families, not individual Woo rows: variants must never split
  // at a page boundary. Fetch only lightweight identity/sort fields for this pass.
  for (let inicio = 0; ; inicio += lote) {
    const { data, error } = await supabase.from("catalog_products")
      .select(colunasIndice)
      .eq("organization_id", activeOrg.orgId)
      .order("id").range(inicio, inicio + lote - 1);
    if (error) throw new Error("No se pudo leer el catálogo.", { cause: error });
    const linhas = (data ?? []) as unknown as IndiceCatalogo[];
    indice.push(...linhas);
    if (linhas.length < lote) break;
  }

  const { chaves, total: count } = paginarFichas(indice, paginaSolicitada, porPagina, busca);
  const pagina = Math.min(paginaSolicitada, Math.max(1, Math.ceil(count / porPagina)));
  const produtos: Produto[] = [];
  if (chaves.length > 0) {
    const sozinhos = chaves.filter((chave) => chave.startsWith("produto:")).map((chave) => chave.slice(8));
    const pais = chaves.filter((chave) => chave.startsWith("woo:")).map((chave) => chave.slice(4));
    const filtros = [
      ...(sozinhos.length ? [`id.in.(${sozinhos.join(",")})`] : []),
      ...(pais.length ? [`and(origem.eq.woocommerce,woo_parent_id.in.(${pais.join(",")}))`] : []),
    ];
    const colunas = COLUNAS_DO_PRODUTO +
      ", woo_parent_id, woo_disponivel, woo_parent_nome:ficha_woocommerce->parent->>name" +
      ", woo_parent_sku:ficha_woocommerce->parent->>sku, woo_variant_attributes:ficha_woocommerce->attributes" +
      ", woo_seen_at, woo_parent_fotos:ficha_woocommerce->orbit_parent_gallery->fotos";
    const carregados: Produto[] = [];
    for (let inicio = 0; ; inicio += lote) {
      const { data, error } = await supabase.from("catalog_products")
        .select(colunas)
        .eq("organization_id", activeOrg.orgId)
        .or(filtros.join(","))
        .order("nome").order("id").range(inicio, inicio + lote - 1);
      if (error) throw new Error("No se pudieron leer las fichas.", { cause: error });
      const linhas = (data ?? []) as unknown as Produto[];
      carregados.push(...linhas);
      if (linhas.length < lote) break;
    }
    const fichas = agruparFichas(carregados);
    produtos.push(...chaves.flatMap((chave) => fichas.get(chave) ?? []));
  }

  // O bucket é privado: a tela recebe URL assinada de 1 h, montada aqui. Só
  // caminho que é DO produto (ver `fotoPertenceAoProduto`) — a assinatura é
  // por service role, e a linha é gravável pelo PostgREST.
  const caminhos = new Set(produtos.flatMap((p) =>
    (p.fotos ?? []).filter((c) => fotoPertenceAoProduto(c, activeOrg.orgId, p.id)),
  ));
  for (const variantes of agruparFichas(produtos).values()) {
    const pai = variantes[0] && idPaiWoo(variantes[0]);
    if (!pai) continue;
    for (const caminho of galeriaDoPaiWoo(variantes)) {
      if (typeof caminho === "string" && fotoPertenceAoProduto(caminho, activeOrg.orgId, donoDaGaleriaPaiWoo(pai))) {
        caminhos.add(caminho);
      }
    }
  }
  const urlsDasFotos: Record<string, string> = {};
  if (caminhos.size > 0) {
    const { data: assinadas } = await createAdminClient()
      .storage.from(BUCKET_DAS_FOTOS)
      .createSignedUrls([...caminhos], 3600);
    for (const a of assinadas ?? []) {
      if (a.path && a.signedUrl) urlsDasFotos[a.path] = a.signedUrl;
    }
  }

  return (
    <>
    {count > 0 && <nav aria-label={t("Páginas del catálogo")} className="mx-auto flex max-w-5xl gap-4 px-6 pt-4">
      {pagina > 1 && <Link href={urlDoCatalogo(busca, pagina - 1)}>{t("Anterior")}</Link>}
      <span>{t("Página")} {pagina} · {count} {t("Produtos").toLocaleLowerCase()}</span>
      {pagina * porPagina < count && <Link href={urlDoCatalogo(busca, pagina + 1)}>{t("Próxima")}</Link>}
    </nav>}
    <ProdutosClient
      inicial={produtos}
      busca={busca}
      moeda={moeda}
      urlsDasFotos={urlsDasFotos}
      podeEditar={podeEditar}
      textos={{
        titulo: t("Produtos"),
        subtitulo: t(
          "O catálogo da loja. É daqui que o atendente de IA tira o preço quando alguém pergunta.",
        ),
        vazio: t("Nenhum produto cadastrado ainda"),
        variantes: user.idioma === "es" ? ["variante", "variantes"] :
          user.idioma === "pt-BR" ? ["variação", "variações"] : ["variant", "variants"],
        vazioDica: t(
          "Enquanto o catálogo estiver vazio, o atendente responde que não encontrou o produto — mesmo que a loja tenha.",
        ),
      }}
    />
    </>
  );
}
