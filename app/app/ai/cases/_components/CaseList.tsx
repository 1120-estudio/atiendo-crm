"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { formatDistanceToNowStrict } from "date-fns";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCases, type CaseListItem } from "@/hooks/ai/useCases";
import { STATUS_BADGE_VARIANT, STATUS_LABEL, tipoDeCasoLabel } from "@/lib/ai/case-copy";
import { CaretLeft, Robot } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/i18n/useT";
import { CaseDetail } from "./CaseDetail";

type CaseTab = "open" | "resolved";
interface CaseWorkspace {
  tab: CaseTab;
  selectedId: string | null;
  onTab: (tab: CaseTab) => void;
  onSelect: (id: string | null) => void;
  conversationHref: (conversationId: string) => string;
}

export function CaseList({ workspace }: { workspace?: CaseWorkspace } = {}) {
  const t = useT();
  const [tabLocal, setTabLocal] = useState<CaseTab>("open");
  // Deep link: o aviso "um atendimento espera decisão" na Central manda para cá
  // com o id do caso. Sem isto ele abriria a LISTA, e quem clicou teria que
  // caçar de qual caso o aviso falava — um aviso que não leva ao seu assunto é
  // meio aviso. Só o valor INICIAL: clicar na lista continua mandando, e a URL
  // não vira estado a sincronizar.
  // `?.` porque o hook devolve null fora de um contexto de navegação (o que
  // acontece em teste e em render estático). Sem a guarda, a tela inteira
  // quebra com "Cannot read properties of null".
  const idDaUrl = useSearchParams()?.get("caso") ?? null;
  const [selectedIdLocal, setSelectedIdLocal] = useState<string | null>(idDaUrl);
  const tab = workspace?.tab ?? tabLocal;
  const selectedId = workspace ? workspace.selectedId : selectedIdLocal;
  const setTab = workspace?.onTab ?? setTabLocal;
  const setSelectedId = workspace?.onSelect ?? setSelectedIdLocal;
  const { data, isLoading, isError, isFetching, refetch } = useCases(tab);

  return (
    <div className={cn("flex min-h-0 flex-1 gap-6", workspace && "gap-0")}>
      <div className={cn(
        "w-full shrink-0 flex-col gap-4",
        workspace
          ? cn("min-h-0 overflow-y-auto p-3 md:max-w-xs md:border-r md:border-border", selectedId ? "hidden md:flex" : "flex")
          : "flex max-w-xs",
      )}>
        <Tabs value={tab} onValueChange={(v) => setTab(v === "resolved" ? "resolved" : "open")}>
          <TabsList>
            <TabsTrigger value="open">{t("Abertos")}{data ? ` (${data.open_count})` : ""}</TabsTrigger>
            <TabsTrigger value="resolved">{t("Concluídos")}</TabsTrigger>
          </TabsList>
        </Tabs>

        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : isError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center" role="alert">
            <p className="text-sm font-medium">{t("Falha ao carregar os casos.")}</p>
            <Button type="button" variant="outline" disabled={isFetching} onClick={() => void refetch()}>
              {t("Tentar novamente")}
            </Button>
          </div>
        ) : !data || data.cases.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center">
            <Robot size={28} className="text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium">
              {tab === "open" ? t("Nenhum caso aberto") : t("Nenhum caso concluído")}
            </p>
            <p className="text-xs text-muted-foreground">
              {tab === "open"
                ? t("Quando a IA precisar de você, aparece aqui.")
                : t("Casos concluídos, cancelados ou repassados ficam aqui.")}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {data.cases.map((c) => (
              <CaseRow
                key={c.id}
                item={c}
                selected={c.id === selectedId}
                onSelect={() => setSelectedId(c.id)}
              />
            ))}
          </ul>
        )}
      </div>

      <div className={cn(
        "min-w-0 flex-1",
        workspace && cn("min-h-0 flex-col overflow-y-auto p-3 md:p-4", selectedId ? "flex" : "hidden md:flex"),
      )}>
        {workspace && selectedId ? (
          <Button variant="ghost" size="sm" className="mb-3 w-fit gap-1" onClick={() => setSelectedId(null)}>
            <CaretLeft size={16} aria-hidden />
            {t("Voltar para")} {t("Casos")}
          </Button>
        ) : null}
        <CaseDetail caseId={selectedId} conversationHref={workspace?.conversationHref} />
      </div>
    </div>
  );
}

function CaseRow({
  item,
  selected,
  onSelect,
}: {
  item: CaseListItem;
  selected: boolean;
  onSelect: () => void;
}) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const when = formatDistanceToNowStrict(new Date(item.opened_at), { addSuffix: true, locale: localeDaData });
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        data-testid="case-item"
        className={cn(
          "flex w-full flex-col items-start gap-1 px-4 py-3 text-left transition-colors hover:bg-accent-soft",
          selected && "bg-accent-soft",
        )}
      >
        <div className="flex w-full items-center justify-between gap-2">
          <p className="truncate text-sm font-medium">{item.title}</p>
          <Badge variant={STATUS_BADGE_VARIANT[item.status]} className="shrink-0">
            {t(STATUS_LABEL[item.status])}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {/* O assunto vem ANTES do nome: quem tria a fila decide por ele, e o
              nome só importa depois de escolher o caso. */}
          {t(tipoDeCasoLabel(item.kind))} · {item.contact_name ?? t("Contato sem nome")} · {when}
        </p>
      </button>
    </li>
  );
}
