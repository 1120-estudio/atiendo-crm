"use client";

import * as React from "react";
import { ConexaoWooCommerce } from "./_woocommerce";
import { useRouter } from "next/navigation";
import Form from "next/form";
import Link from "next/link";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { apiClient } from "@/lib/api/client";
import { MOEDA_PADRAO } from "@/lib/money";
import { agruparFichas, galeriaDoPaiWoo, urlDoCatalogo } from "@/lib/catalogo/agrupamento-woo";
import { formatPrecoDoCatalogo, precoParaEdicao } from "@/lib/catalogo/preco";
import { precoParaCentavos, type Produto } from "@/lib/schemas/produtos";

interface Textos {
  titulo: string;
  subtitulo: string;
  vazio: string;
  vazioDica: string;
  variantes: [string, string];
}

interface ResumoDaImportacao {
  total_linhas: number;
  criados: number;
  atualizados: number;
  erros: Array<{ linha: number; motivo: string }>;
  colunas_ignoradas: string[];
}

interface Rascunho {
  codigo: string;
  nome: string;
  descricao: string;
  marca: string;
  categoria: string;
  preco: string;
  custo: string;
  quantidade: string;
  controla_estoque: boolean;
}

const VAZIO: Rascunho = {
  codigo: "",
  nome: "",
  descricao: "",
  marca: "",
  categoria: "",
  preco: "",
  custo: "",
  quantidade: "0",
  controla_estoque: true,
};

function doRascunho(
  r: Rascunho,
  t: (s: string) => string,
): Record<string, unknown> | { erro: string } {
  const preco_cents = precoParaCentavos(r.preco);
  if (preco_cents === null) return { erro: t("Preço inválido. Escreva assim: 5.499,00") };
  const custo_cents = r.custo.trim() === "" ? null : precoParaCentavos(r.custo);
  if (r.custo.trim() !== "" && custo_cents === null) return { erro: t("Custo inválido.") };

  return {
    codigo: r.codigo.trim(),
    nome: r.nome.trim(),
    descricao: r.descricao.trim(),
    marca: r.marca.trim(),
    categoria: r.categoria.trim(),
    preco_cents,
    custo_cents,
    controla_estoque: r.controla_estoque,
    quantidade: Number(r.quantidade) || 0,
  };
}

/**
 * As fotos de UM produto: pôr, tirar e trocar a ordem. A primeira é a capa, e é
 * na ordem daqui que o atendente de IA as manda ao cliente.
 *
 * Toda mudança vai ao servidor e volta pelo `router.refresh()`: as URLs são
 * assinadas pela página, e a lista que vale é a do banco.
 */
function FotosDoProduto({ produto, urls }: { produto: Produto; urls: Record<string, string> }) {
  const t = useT();
  const router = useRouter();
  const [ocupado, setOcupado] = React.useState(false);
  const entradaRef = React.useRef<HTMLInputElement>(null);
  const fotos = produto.fotos ?? [];

  async function subir(arquivo: File) {
    setOcupado(true);
    try {
      const form = new FormData();
      form.append("file", arquivo);
      const res = await fetch(`/api/v1/products/${produto.id}/fotos`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast.error(json?.error?.message ?? t("Não consegui enviar a foto."));
        return;
      }
      toast.success(t("Foto adicionada"));
      router.refresh();
    } catch {
      toast.error(t("Não consegui enviar a foto."));
    } finally {
      setOcupado(false);
      if (entradaRef.current) entradaRef.current.value = "";
    }
  }

  async function gravarOrdem(nova: string[], aviso: string) {
    setOcupado(true);
    try {
      await apiClient.put(`/api/v1/products/${produto.id}/fotos`, { fotos: nova });
      toast.success(aviso);
      router.refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }

  function mover(i: number, delta: -1 | 1) {
    const nova = [...fotos];
    [nova[i], nova[i + delta]] = [nova[i + delta]!, nova[i]!];
    void gravarOrdem(nova, t("Ordem das fotos salva"));
  }

  return (
    <div className="border-t bg-muted/30 p-3" data-testid={`fotos-${produto.codigo}`}>
      <p className="mb-2 text-xs text-muted-foreground">
        {t(
          "A primeira foto é a capa. O atendente de IA manda as fotos nesta ordem quando apresenta o produto.",
        )}
      </p>
      <ul className="flex flex-wrap gap-3">
        {fotos.map((caminho, i) => (
          <li key={caminho} className="w-28" data-testid="foto-do-produto">
            {urls[caminho] ? (
              // URL assinada e curta, de outro host: `next/image` exigiria allowlist no build.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={urls[caminho]}
                alt={`${produto.nome} — ${t("foto")} ${i + 1}`}
                className="h-28 w-28 rounded-md border object-cover"
              />
            ) : (
              <div className="flex h-28 w-28 items-center justify-center rounded-md border text-xs text-muted-foreground">
                {t("Sem prévia")}
              </div>
            )}
            <div className="mt-1 flex justify-between">
              <Button
                variant="ghost"
                size="sm"
                disabled={ocupado || i === 0}
                onClick={() => mover(i, -1)}
                aria-label={t("Mover a foto para a esquerda")}
              >
                ←
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={ocupado}
                onClick={() =>
                  void gravarOrdem(
                    fotos.filter((c) => c !== caminho),
                    t("Foto removida"),
                  )
                }
                aria-label={t("Remover a foto")}
                data-testid="remover-foto"
              >
                ✕
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={ocupado || i === fotos.length - 1}
                onClick={() => mover(i, 1)}
                aria-label={t("Mover a foto para a direita")}
              >
                →
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <input
        ref={entradaRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        data-testid="arquivo-foto"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void subir(f);
        }}
      />
      <div className="mt-3 flex items-center gap-3">
        <Button
          variant="outline"
          size="sm"
          disabled={ocupado}
          onClick={() => entradaRef.current?.click()}
          data-testid="adicionar-foto"
        >
          {t(ocupado ? "Salvando…" : "Adicionar foto")}
        </Button>
        <span className="text-xs text-muted-foreground">
          {t("JPG, PNG ou WebP estático, até 5 MB por foto.")}
        </span>
      </div>
    </div>
  );
}

export function ProdutosClient({
  inicial,
  busca = "",
  moeda = MOEDA_PADRAO,
  urlsDasFotos,
  podeEditar,
  textos,
}: {
  inicial: Produto[];
  busca?: string;
  moeda?: string;
  urlsDasFotos: Record<string, string>;
  podeEditar: boolean;
  textos: Textos;
}) {
  const t = useT();
  const router = useRouter();
  const [criando, setCriando] = React.useState(false);
  const [editando, setEditando] = React.useState<Produto | null>(null);
  const [excluindo, setExcluindo] = React.useState<Produto | null>(null);
  const [apagando, setApagando] = React.useState(false);
  const [rascunho, setRascunho] = React.useState<Rascunho>(VAZIO);
  const [salvando, setSalvando] = React.useState(false);
  const [importando, setImportando] = React.useState(false);
  const [resumo, setResumo] = React.useState<ResumoDaImportacao | null>(null);
  const arquivoRef = React.useRef<HTMLInputElement>(null);
  const [fotosAbertas, setFotosAbertas] = React.useState<string | null>(null);
  const moedaDoFormulario = editando?.moeda ?? moeda;
  const precoInterpretado = precoParaCentavos(rascunho.preco);
  const custoInterpretado = precoParaCentavos(rascunho.custo);

  function fecharFormulario() {
    setCriando(false);
    setEditando(null);
    setRascunho(VAZIO);
  }

  function editar(p: Produto) {
    setEditando(p);
    setCriando(true);
    setRascunho({
      codigo: p.codigo,
      nome: p.nome,
      descricao: p.descricao ?? "",
      marca: p.marca ?? "",
      categoria: p.categoria ?? "",
      preco: precoParaEdicao(p.preco_cents),
      custo: p.custo_cents === null ? "" : precoParaEdicao(p.custo_cents),
      quantidade: String(p.quantidade),
      controla_estoque: p.controla_estoque,
    });
  }

  async function excluir() {
    if (!excluindo || apagando) return;
    setApagando(true);
    try {
      await apiClient.delete(`/api/v1/products/${excluindo.id}`);
      if (editando?.id === excluindo.id) fecharFormulario();
      if (fotosAbertas === excluindo.id) setFotosAbertas(null);
      setExcluindo(null);
      toast.success(t("Produto excluído"));
      router.refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setApagando(false);
    }
  }

  const fichas = React.useMemo(() => [...agruparFichas(inicial)], [inicial]);

  async function salvar() {
    const corpo = doRascunho(rascunho, t);
    if ("erro" in corpo) {
      toast.error(corpo.erro as string);
      return;
    }
    setSalvando(true);
    try {
      if (editando) await apiClient.patch(`/api/v1/products/${editando.id}`, corpo);
      else await apiClient.post("/api/v1/products", corpo);
      toast.success(t(editando ? "Produto atualizado" : "Produto cadastrado"));
      fecharFormulario();
      router.refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setSalvando(false);
    }
  }

  async function importar(arquivo: File) {
    setImportando(true);
    setResumo(null);
    try {
      const form = new FormData();
      form.append("file", arquivo);
      const res = await fetch("/api/v1/products/import", { method: "POST", body: form });
      const json = (await res.json()) as
        { data: ResumoDaImportacao } | { error?: { message?: string } };
      if (!res.ok || !("data" in json)) {
        const msg = "error" in json ? json.error?.message : undefined;
        toast.error(msg ?? t("Não consegui ler essa planilha."));
        return;
      }
      // O resumo fica NA TELA, não num toast que some em 4 segundos: quem
      // importou 300 produtos precisa ler quais linhas foram recusadas e por quê.
      setResumo(json.data);
      router.refresh();
    } catch {
      toast.error(t("Não consegui enviar o arquivo."));
    } finally {
      setImportando(false);
      if (arquivoRef.current) arquivoRef.current.value = "";
    }
  }

  async function alternarAtivo(p: Produto) {
    try {
      await apiClient.patch(`/api/v1/products/${p.id}`, { ativo: !p.ativo });
      toast.success(t(p.ativo ? "Produto desativado" : "Produto reativado"));
      router.refresh();
    } catch (e) {
      showApiError(e);
    }
  }

  function linhaProduto(p: Produto, variante = false) {
    const opcoes = (p.woo_variant_attributes ?? []).flatMap(({ name, option }) =>
      option?.trim() ? [name?.trim() ? `${name}: ${option}` : option] : [],
    );
    const titulo = variante && opcoes.length > 0 ? opcoes.join(" · ") : p.nome;
    const capa = p.fotos?.[0] ? urlsDasFotos[p.fotos[0]] : undefined;
    return (
      <li key={p.id} data-testid={`produto-${p.codigo}`}>
        <div className="flex flex-wrap items-center gap-4 p-3">
          {capa ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={capa} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" />
          ) : null}
          <div className="min-w-0 flex-1">
            <p
              className={`truncate font-medium ${p.ativo ? "" : "text-muted-foreground line-through"}`}
            >
              {titulo}
            </p>
            {!variante && p.descricao ? (
              <p className="mt-2 text-sm whitespace-pre-line text-muted-foreground">
                {p.descricao}
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {p.codigo}
              {p.marca ? ` · ${p.marca}` : ""}
              {p.woo_disponivel === false
                ? ` · ${t("indisponível")}`
                : p.controla_estoque
                ? ` · ${p.quantidade} ${t("em estoque")}`
                : ` · ${t("sem controle de estoque")}`}
            </p>
          </div>
          <span className="shrink-0 font-medium tabular-nums">
            {formatPrecoDoCatalogo(p.preco_cents, p.moeda)}
          </span>
          {podeEditar ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={salvando}
                onClick={() => editar(p)}
                data-testid={`editar-${p.codigo}`}
              >
                {t("Editar")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setFotosAbertas((v) => (v === p.id ? null : p.id))}
                aria-expanded={fotosAbertas === p.id}
                data-testid={`abrir-fotos-${p.codigo}`}
              >
                {t("Fotos")} ({p.fotos?.length ?? 0})
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={() => setExcluindo(p)}
                data-testid={`excluir-${p.codigo}`}
              >
                {t("Excluir")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void alternarAtivo(p)}
                data-testid={`alternar-${p.codigo}`}
              >
                {t(p.ativo ? "Desativar" : "Reativar")}
              </Button>
            </>
          ) : null}
        </div>
        {podeEditar && fotosAbertas === p.id ? (
          <FotosDoProduto produto={p} urls={urlsDasFotos} />
        ) : null}
      </li>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl p-6" data-testid="tela-produtos">
      {podeEditar && <ConexaoWooCommerce />}
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">{textos.titulo}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{textos.subtitulo}</p>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Form action={urlDoCatalogo()} key={busca} role="search" className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <input
            name="q"
            type="search"
            defaultValue={busca}
            maxLength={200}
            placeholder={t("Buscar por nome, código ou marca")}
            aria-label={t("Buscar por nome, código ou marca")}
            className="h-9 min-w-0 flex-1 rounded-md border px-3 text-sm sm:w-60"
            data-testid="busca-produto"
          />
          <Button type="submit" variant="outline">{t("Buscar")}</Button>
          {busca && <Button asChild variant="ghost"><Link href={urlDoCatalogo()}>{t("Limpar")}</Link></Button>}
        </Form>
        {podeEditar ? (
          <>
            <Button
              disabled={salvando}
              onClick={() => {
                if (criando) fecharFormulario();
                else {
                  setRascunho(VAZIO);
                  setEditando(null);
                  setCriando(true);
                }
              }}
              data-testid="novo-produto"
            >
              {t(criando ? "Cancelar" : "Novo produto")}
            </Button>
            <input
              ref={arquivoRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              data-testid="arquivo-planilha"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importar(f);
              }}
            />
            <Button
              variant="outline"
              disabled={importando}
              onClick={() => arquivoRef.current?.click()}
              data-testid="importar-planilha"
            >
              {t(importando ? "Importando…" : "Importar planilha")}
            </Button>
          </>
        ) : null}
      </div>

      {podeEditar ? (
        // Rota de API que devolve o arquivo com `content-disposition:
        // attachment` — é download, não navegação de página, e `<Link>` do Next
        // faria navegação de cliente para algo que não é tela.
        <a
          href="/api/v1/products/import"
          download="modelo-catalogo.csv"
          className="mb-4 inline-block text-xs text-muted-foreground underline"
          data-testid="modelo-planilha"
        >
          {t("Baixar planilha modelo")}
        </a>
      ) : null}

      {resumo ? (
        <div className="mb-6 rounded-lg border p-4 text-sm" data-testid="resumo-importacao">
          <p className="font-medium">
            {resumo.criados} {t("novos")} · {resumo.atualizados} {t("atualizados")} ·{" "}
            {resumo.total_linhas} {t("linhas na planilha")}
          </p>
          {resumo.colunas_ignoradas.length > 0 ? (
            <p className="mt-2 text-muted-foreground">
              {t("Não usei estas colunas:")} {resumo.colunas_ignoradas.join(", ")}.
            </p>
          ) : null}
          {resumo.erros.length > 0 ? (
            <div className="mt-3">
              <p className="font-medium">{t("Linhas que não entraram:")}</p>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {resumo.erros.slice(0, 20).map((e) => (
                  <li key={`${e.linha}-${e.motivo}`}>
                    {t("Linha")} {e.linha}: {e.motivo}
                  </li>
                ))}
              </ul>
              {resumo.erros.length > 20 ? (
                <p className="mt-1 text-muted-foreground">
                  {t("…e mais")} {resumo.erros.length - 20}.
                </p>
              ) : null}
            </div>
          ) : null}
          <button className="mt-3 text-xs underline" onClick={() => setResumo(null)}>
            {t("Fechar")}
          </button>
        </div>
      ) : null}

      {criando && podeEditar ? (
        <form
          className="mb-6 rounded-lg border p-4"
          data-testid="form-produto"
          onSubmit={(e) => {
            e.preventDefault();
            if (!salvando) void salvar();
          }}
        >
          <p className="mb-3 font-medium">{t(editando ? "Editar produto" : "Novo produto")}</p>
          <fieldset disabled={salvando}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                {t("Código")}
                <input
                  value={rascunho.codigo}
                  onChange={(e) => setRascunho({ ...rascunho, codigo: e.target.value })}
                  className="mt-1 h-9 w-full rounded-md border px-3"
                  data-testid="produto-codigo"
                />
              </label>
              <label className="text-sm">
                {t("Nome")}
                <input
                  value={rascunho.nome}
                  onChange={(e) => setRascunho({ ...rascunho, nome: e.target.value })}
                  className="mt-1 h-9 w-full rounded-md border px-3"
                  data-testid="produto-nome"
                />
              </label>
              <label className="text-sm">
                {t("Marca")}
                <input
                  value={rascunho.marca}
                  onChange={(e) => setRascunho({ ...rascunho, marca: e.target.value })}
                  className="mt-1 h-9 w-full rounded-md border px-3"
                />
              </label>
              <label className="text-sm">
                {t("Categoria")}
                <input
                  value={rascunho.categoria}
                  onChange={(e) => setRascunho({ ...rascunho, categoria: e.target.value })}
                  className="mt-1 h-9 w-full rounded-md border px-3"
                />
              </label>
              <label className="text-sm">
                {t("Preço de venda")}
                <span className="ml-1 text-muted-foreground">({moedaDoFormulario})</span>
                <input
                  value={rascunho.preco}
                  onChange={(e) => setRascunho({ ...rascunho, preco: e.target.value })}
                  inputMode="decimal"
                  placeholder="24950"
                  className="mt-1 h-9 w-full rounded-md border px-3"
                  data-testid="produto-preco"
                />
                {precoInterpretado !== null ? (
                  <span
                    className="mt-1 block text-xs text-muted-foreground"
                    data-testid="preco-interpretado"
                  >
                    {t("Valor que será salvo:")}{" "}
                    {formatPrecoDoCatalogo(precoInterpretado, moedaDoFormulario)} (
                    {moedaDoFormulario})
                  </span>
                ) : null}
              </label>
              <label className="text-sm">
                {t("Custo")} <span className="text-muted-foreground">{t("(opcional)")}</span>
                <span className="ml-1 text-muted-foreground">({moedaDoFormulario})</span>
                <input
                  value={rascunho.custo}
                  onChange={(e) => setRascunho({ ...rascunho, custo: e.target.value })}
                  inputMode="decimal"
                  placeholder="20000"
                  className="mt-1 h-9 w-full rounded-md border px-3"
                />
                {custoInterpretado !== null ? (
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {t("Valor que será salvo:")}{" "}
                    {formatPrecoDoCatalogo(custoInterpretado, moedaDoFormulario)} (
                    {moedaDoFormulario})
                  </span>
                ) : null}
                <span className="mt-1 block text-xs text-muted-foreground">
                  {t("Custo interno de referência. Não aparece para o cliente.")}
                </span>
              </label>
            </div>

            <label className="mt-3 block text-sm">
              {t("Descrição e características")}
              <textarea
                value={rascunho.descricao}
                onChange={(e) => setRascunho({ ...rascunho, descricao: e.target.value })}
                maxLength={2000}
                rows={5}
                className="mt-1 w-full rounded-md border px-3 py-2"
                data-testid="produto-descricao"
              />
              <span className="mt-1 block text-xs text-muted-foreground">
                {t(
                  "Inclua benefícios, medidas, materiais e características. O assistente consulta este texto ao buscar o produto.",
                )}
              </span>
            </label>

            <label className="mt-3 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={rascunho.controla_estoque}
                onChange={(e) => setRascunho({ ...rascunho, controla_estoque: e.target.checked })}
                data-testid="produto-controla-estoque"
              />
              {t("Controlar estoque deste produto")}
            </label>
            {rascunho.controla_estoque ? (
              <label className="mt-2 block text-sm">
                {t("Quantidade")}
                <input
                  value={rascunho.quantidade}
                  type="number"
                  min="0"
                  step="1"
                  onChange={(e) => setRascunho({ ...rascunho, quantidade: e.target.value })}
                  className="mt-1 h-9 w-32 rounded-md border px-3"
                />
              </label>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">
                {t(
                  "Sem controle de estoque, este produto sempre aparece como disponível para o atendente — é o certo para item sob encomenda ou fracionado.",
                )}
              </p>
            )}

            <div className="mt-4 flex gap-3">
              <Button type="submit" disabled={salvando} data-testid="salvar-produto">
                {t(salvando ? "Salvando…" : editando ? "Salvar alterações" : "Salvar produto")}
              </Button>
              <Button type="button" variant="outline" onClick={fecharFormulario}>
                {t("Cancelar")}
              </Button>
            </div>
          </fieldset>
        </form>
      ) : null}

      {fichas.length === 0 ? (
        <div
          className="rounded-lg border border-dashed p-8 text-center"
          data-testid="produtos-vazio"
        >
          <p className="font-medium">{busca ? t("Nenhum resultado") : textos.vazio}</p>
          {!busca && <p className="mt-1 text-sm text-muted-foreground">{textos.vazioDica}</p>}
        </div>
      ) : (
        <ul className="divide-y rounded-lg border" data-testid="lista-produtos">
          {fichas.map(([chave, itens]) => {
            const primeiro = itens[0]!;
            if (!chave.startsWith("woo:")) return linhaProduto(primeiro);
            const galeria = galeriaDoPaiWoo(itens).filter(foto => urlsDasFotos[foto]);
            const capa = galeria[0] ?? itens.map((p) => p.fotos?.[0]).find((foto) => foto && urlsDasFotos[foto]);
            const nome = primeiro.woo_parent_nome?.trim() || primeiro.nome;
            return (
              <li key={chave} data-testid={`ficha-woo-${chave.slice(4)}`}>
                <details open={busca.trim() !== "" ? true : undefined}>
                  <summary className="cursor-pointer list-none p-3 [&::-webkit-details-marker]:hidden">
                    <span className="inline-flex w-full items-center gap-3 align-middle">
                      {capa ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={urlsDasFotos[capa]} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" />
                      ) : null}
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{nome}</span>
                        {primeiro.woo_parent_sku ? (
                          <span className="text-xs text-muted-foreground">{primeiro.woo_parent_sku}</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 rounded-full bg-muted px-3 py-1 text-xs">
                        {itens.length} {textos.variantes[itens.length === 1 ? 0 : 1]}
                      </span>
                      <span aria-hidden="true">⌄</span>
                    </span>
                  </summary>
                  {galeria.length > 0 ? (
                    <div className="border-t p-3" data-testid={`galeria-woo-${chave.slice(4)}`}>
                      <p className="mb-2 text-sm font-medium">{t("Fotos")} · {nome}</p>
                      <ul className="flex flex-wrap gap-2">
                        {galeria.map((caminho, indice) => (
                          <li key={caminho}>
                            <a href={urlsDasFotos[caminho]} target="_blank" rel="noreferrer" aria-label={`${nome} · ${indice + 1}`}>
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={urlsDasFotos[caminho]} alt="" loading="lazy" className="h-14 w-14 rounded-md object-cover" />
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <ul className="divide-y border-t bg-muted/20">
                    {itens.map((p) => linhaProduto(p, true))}
                  </ul>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      <AlertDialog
        open={excluindo !== null}
        onOpenChange={(open) => {
          if (!open && !apagando) setExcluindo(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Excluir produto?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {excluindo?.nome}.{" "}
              {t(
                "O produto e suas fotos serão removidos do catálogo. Esta ação não pode ser desfeita.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={apagando}>{t("Cancelar")}</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={apagando}
              onClick={() => void excluir()}
              data-testid="confirmar-exclusao-produto"
            >
              {t(apagando ? "Excluindo…" : "Excluir produto")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
