"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CaseList } from "@/app/app/ai/cases/_components/CaseList";
import { useT } from "@/hooks/i18n/useT";
import { cn } from "@/lib/utils";
import { InboxLayout, type InboxLayoutProps } from "./InboxLayout";

const PATH = "/app/inbox";

/** Todas as transições preservam o filtro do outro modo. Os IDs não dão acesso;
 * as leituras continuam nas rotas de Casos/Conversas com suas permissões atuais. */
function inboxHref(search: string, updates: Record<string, string | null>): string {
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null) params.delete(key);
    else params.set(key, value);
  }
  return params.size ? `${PATH}?${params.toString()}` : PATH;
}

export function InboxWorkspace({
  podeVerCasos,
  ...inbox
}: Pick<InboxLayoutProps, "initialSelectedId" | "rascunho"> & { podeVerCasos: boolean }) {
  const t = useT();
  const params = useSearchParams();
  if (!podeVerCasos) return <InboxLayout {...inbox} />;

  const search = params?.toString() ?? "";
  const casos = params?.get("mode") === "cases";
  const caseStatus = params?.get("caseStatus") === "resolved" ? "resolved" : "open";
  const caseId = params?.get("caseId") || null;
  const veioDoCaso = !casos && params?.get("fromCase") === "1";
  const hrefConversas = inboxHref(search, { mode: null, caseId: null, fromCase: null });
  const hrefCasos = inboxHref(search, { mode: "cases", caseId: null, fromCase: null });
  const navLink = (selected: boolean) => cn(
    "inline-flex min-h-10 items-center border-b-2 px-3 text-sm font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    selected ? "border-primary text-text" : "border-transparent text-muted-foreground hover:text-text",
  );
  const nav = (
    <nav aria-label={t("Inbox")} className="flex items-center border-b border-border px-2">
      <Link href={hrefConversas} scroll={false} prefetch={false} className={navLink(!casos)} aria-current={!casos ? "page" : undefined}>
        {t("Conversas")}
      </Link>
      <Link href={hrefCasos} scroll={false} prefetch={false} className={navLink(casos)} aria-current={casos ? "page" : undefined}>
        {veioDoCaso ? `${t("Voltar para")} ${t("Casos")}` : t("Casos")}
      </Link>
    </nav>
  );
  if (!casos) return <InboxLayout {...inbox} workspaceNav={nav} />;

  const navegar = (updates: Record<string, string | null>) =>
    window.history.pushState(null, "", inboxHref(search, updates));
  return (
    <div className="flex h-[calc(100dvh-3.5rem-var(--space-6)-max(var(--space-6),var(--rodape-ocupado,0px)))] min-h-0 flex-col">
      {nav}
      <CaseList workspace={{
        tab: caseStatus,
        selectedId: caseId,
        onTab: (tab) => navegar({ caseStatus: tab, caseId: null }),
        onSelect: (id) => navegar({ caseId: id }),
        conversationHref: (id) => inboxHref(search, {
          id, mode: null, caseId: null, fromCase: "1", rascunho: null,
        }),
      }} />
    </div>
  );
}
