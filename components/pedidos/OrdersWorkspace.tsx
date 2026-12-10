"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useId, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { cn } from "@/lib/utils";
import { OrderReviews } from "./OrderReviews";
import { OrderCard } from "./OrderCard";
import { moneyCRC, orderTabs, parseOrderTab, type OrderTab } from "./order-ui";
import { type OrderList, useOrders } from "./use-orders";
import { localRange, type RetailPerformance } from "@/lib/retail-orders/model";

const tabLabels: Record<OrderTab, string> = {
  confirm: "Por confirmar", verify: "Verificar pagamento", dispatch: "Por despachar", collect: "Por cobrar",
  attention: "Precisa de atenção", all: "Todos",
};
const tabHelp: Record<OrderTab, string> = {
  confirm: "Confira pedidos novos, dados de entrega e comprovantes que ainda não chegaram.",
  verify: "Um comprovante não é um pagamento confirmado. Confira a entrada antes de registrar.",
  dispatch: "Veja os pedidos confirmados e atualize o envio ou a entrega.",
  collect: "Registre o dinheiro quando a loja receber o repasse da entrega.",
  attention: "Resolva diferenças de valor, problemas na entrega e outras ocorrências.",
  all: "Consulte o histórico de pedidos. Entrega e pagamento aparecem em estados separados.",
};
type DateBasis = "created" | "confirmed" | "collected";

function ordersHref(query: Record<string, string | null | undefined> = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  return `/app/pedidos${params.size ? `?${params}` : ""}`;
}

function safeDay(value: string | null): string {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value ? value : "";
}

function beginningOfMonth(today: string) {
  return `${today.slice(0, 7)}-01`;
}

function NavLink({ active, href, children }: { active: boolean; href: string; children: string }) {
  return <Link href={href} aria-current={active ? "page" : undefined} scroll={false} prefetch={false}
    className={cn(
      "flex min-h-11 shrink-0 items-center rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring lg:min-h-9",
      active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
    )}>{children}</Link>;
}

export function OrdersWorkspace({ organizationId, today, canWrite, canReverse }: {
  organizationId: string; today: string; canWrite: boolean; canReverse: boolean;
}) {
  const t = useT();
  const params = useSearchParams();
  const performance = params.get("view") === "performance";
  const reviews = params.get("view") === "reviews";
  const tab = parseOrderTab(params.get("tab"));
  const dateBasis = params.get("date_basis") === "collected" ? "collected" : params.get("date_basis") === "confirmed" ? "confirmed" : "created";
  const from = safeDay(params.get("from")) || (performance ? beginningOfMonth(today) : "");
  const to = safeDay(params.get("to")) || (performance ? today : "");
  const page = Math.max(1, Math.min(10_000, Number(params.get("page")) || 1));
  const queueParams = { tab, from, to, date_basis: dateBasis === "created" ? undefined : dateBasis };
  return <section className="flex min-w-0 flex-1 flex-col gap-4">
    <header>
      <h1 className="text-xl font-semibold">{t("Pedidos")}</h1>
      <p className="text-sm text-text-muted">{t("Acompanhe pedidos, verifique pagamentos e organize despachos.")}</p>
    </header>
    <nav aria-label={t("Área de pedidos")} className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-lg bg-muted p-1">
      <NavLink active={reviews} href={ordersHref({ view: "reviews" })}>{t("A verificar")}</NavLink>
      <NavLink active={!performance && !reviews} href={ordersHref()}>{t("Fila de pedidos")}</NavLink>
      <NavLink active={performance} href={ordersHref({ view: "performance", from, to })}>{t("Desempenho")}</NavLink>
    </nav>
    {!performance && !reviews && <nav aria-label={t("Estado do pedido")} className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-lg bg-muted p-1">
      {orderTabs.map((item) => <NavLink key={item} active={tab === item}
        href={ordersHref({ ...queueParams, tab: item })}>{t(tabLabels[item])}</NavLink>)}
    </nav>}
    {!reviews && <DateFilters key={JSON.stringify([performance, from, to, dateBasis])} performance={performance} tab={tab} from={from} to={to} dateBasis={dateBasis} />}
    {reviews ? <OrderReviews organizationId={organizationId} /> : performance
      ? <PerformanceSection organizationId={organizationId} from={from} to={to} />
      : <QueueSection organizationId={organizationId} tab={tab} from={from} to={to} dateBasis={dateBasis}
        page={page} canWrite={canWrite} canReverse={canReverse} />}
  </section>;
}

function DateFilters({ performance, tab, from, to, dateBasis }: {
  performance: boolean; tab: OrderTab; from: string; to: string; dateBasis: DateBasis;
}) {
  const t = useT();
  const id = useId();
  const router = useRouter();
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const start = String(form.get("from") ?? "");
    const end = String(form.get("to") ?? "");
    const basis = String(form.get("basis") ?? "");
    router.push(ordersHref({
      view: performance ? "performance" : undefined, tab: performance ? undefined : tab,
      from: start, to: end, date_basis: !performance && basis !== "created" ? basis : undefined,
    }), { scroll: false });
  }
  return (
    <form onSubmit={apply} className="flex flex-wrap items-end gap-3">
      <div className="space-y-2">
        <Label htmlFor={`${id}-from`}>{t("Desde")}</Label>
        <Input type="date" id={`${id}-from`} name="from" defaultValue={from} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-to`}>{t("Até")}</Label>
        <Input type="date" id={`${id}-to`} name="to" defaultValue={to} />
      </div>
      {!performance && <div className="space-y-2">
        <Label htmlFor={`${id}-basis`}>{t("Filtrar pela data de")}</Label>
        <select id={`${id}-basis`} name="basis" defaultValue={dateBasis}
          className="h-11 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring lg:h-9">
          <option value="created">{t("Criação do pedido")}</option>
          <option value="confirmed">{t("Confirmação do pedido")}</option>
          <option value="collected">{t("Recebimento do dinheiro")}</option>
        </select>
      </div>}
      <Button type="submit" variant="outline">{t("Aplicar filtros")}</Button>
      {(from || to || dateBasis !== "created") && <Button asChild variant="ghost">
        <Link href={ordersHref({ tab: performance ? undefined : tab, view: performance ? "performance" : undefined })} scroll={false}>
          {performance ? t("Este mês") : t("Limpar filtros")}
        </Link>
      </Button>}
    </form>
  );
}

function QueueSection({ organizationId, tab, from, to, dateBasis, page, canWrite, canReverse }: {
  organizationId: string; tab: OrderTab; from: string; to: string; dateBasis: DateBasis; page: number;
  canWrite: boolean; canReverse: boolean;
}) {
  const t = useT();
  const raw = { tab, from, to, date_basis: dateBasis === "created" ? "" : dateBasis };
  const invalidRange = Boolean(from && to && !localRange(from, to));
  const query = useOrders<OrderList>(organizationId, new URLSearchParams({
    ...Object.fromEntries(Object.entries(raw).filter(([, value]) => value)),
    page: String(Math.floor(page)),
  }), !invalidRange);
  return <div className="space-y-4">
    <p className="text-sm text-text-muted">{t(tabHelp[tab])}</p>
    {invalidRange ? <p role="alert" className="text-sm text-error-fg">{t("Escolha um período válido de até 93 dias.")}</p> :
      query.isPending ? <p role="status" className="text-sm text-text-muted">{t("Carregando pedidos…")}</p> :
        query.isError ? <div className="space-y-2">
          <p role="alert" className="text-sm text-error-fg">{t("Não foi possível carregar os pedidos.")}</p>
          <Button variant="outline" onClick={() => void query.refetch()}>{t("Tentar novamente")}</Button>
        </div> : <>
          {query.data.orders.length
            ? <div className="grid min-w-0 gap-3 lg:grid-cols-2 2xl:grid-cols-3">
              {query.data.orders.map((order) => <OrderCard key={order.id} order={order}
                organizationId={organizationId} canWrite={canWrite} canReverse={canReverse} />)}
            </div>
            : <Card className="space-y-2 p-4">
              <p className="text-sm text-text-muted">{t("Não há pedidos com estes filtros.")}</p>
              {tab === "confirm" && !from && !to && <Button asChild variant="outline"><Link href="/app/inbox">{t("Ir para conversas")}</Link></Button>}
            </Card>}
          {(query.data.total > 25 || page > 1) && <div className="flex flex-wrap items-center gap-2">
            {page > 1 && <Button asChild variant="outline" size="sm"><Link href={ordersHref({ ...raw, page: String(page - 1) })}>{t("Anterior")}</Link></Button>}
            <span className="text-sm text-text-muted">{t("Página")} {page}</span>
            {page * 25 < query.data.total && <Button asChild variant="outline" size="sm"><Link href={ordersHref({ ...raw, page: String(page + 1) })}>{t("Próxima")}</Link></Button>}
          </div>}
        </>}
  </div>;
}

function PerformanceSection({ organizationId, from, to }: { organizationId: string; from: string; to: string }) {
  const t = useT();
  const locale = tagDeIdioma(useIdioma());
  const invalidRange = !localRange(from, to);
  const query = useOrders<RetailPerformance>(organizationId, new URLSearchParams({ view: "performance", from, to }), !invalidRange);
  if (invalidRange) return <p role="alert" className="text-sm text-error-fg">{t("Escolha um período válido de até 93 dias.")}</p>;
  if (query.isPending) return <p role="status" className="text-sm text-text-muted">{t("Carregando desempenho…")}</p>;
  if (query.isError) return <div className="space-y-2">
    <p role="alert" className="text-sm text-error-fg">{t("Não foi possível carregar o desempenho.")}</p>
    <Button variant="outline" onClick={() => void query.refetch()}>{t("Tentar novamente")}</Button>
  </div>;

  const { days, queues } = query.data;
  const totals = days.reduce((sum, day) => ({
    confirmed: sum.confirmed + day.confirmed_orders,
    collected: sum.collected + day.collected_orders,
    net: sum.net + day.net_cents,
  }), { confirmed: 0, collected: 0, net: 0 });
  const dateLabel = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  return (
    <div className="min-w-0 space-y-4">
      <p className="text-sm text-text-muted">
        {t("Horário de Costa Rica. Os pedidos entram pela data de confirmação; o dinheiro, pela data em que foi recebido.")}
      </p>
      <div className="grid min-w-0 gap-3 md:grid-cols-3">
        <Metric title={t("Pedidos confirmados")} value={String(totals.confirmed)}
          href={ordersHref({ tab: "all", date_basis: "confirmed", from, to })} />
        <Metric title={t("Pedidos com dinheiro recebido")} value={String(totals.collected)}
          href={ordersHref({ tab: "all", date_basis: "collected", from, to })} />
        <Metric title={t("Dinheiro líquido recebido")} value={moneyCRC(totals.net)} />
      </div>
      <Card className="min-w-0 overflow-hidden">
        <CardHeader><CardTitle>{t("Movimento por dia")}</CardTitle></CardHeader>
        <CardContent className="pt-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>{t("Data")}</TableHead>
              <TableHead className="text-right">{t("Pedidos confirmados")}</TableHead>
              <TableHead className="text-right">{t("Pedidos com dinheiro recebido")}</TableHead>
              <TableHead className="text-right">{t("Produtos recebidos")}</TableHead>
              <TableHead className="text-right">{t("Envio recebido")}</TableHead>
              <TableHead className="text-right">{t("Devoluções")}</TableHead>
              <TableHead className="text-right">{t("Líquido recebido")}</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {days.map((day) => <TableRow key={day.day}>
                <TableCell className="whitespace-nowrap">{dateLabel.format(new Date(day.day))}</TableCell>
                <TableCell className="text-right tabular-nums">{day.confirmed_orders > 0
                  ? <Link className="text-accent underline-offset-2 hover:underline" href={ordersHref({ tab: "all", date_basis: "confirmed", from: day.day, to: day.day })}>{day.confirmed_orders}</Link>
                  : 0}</TableCell>
                <TableCell className="text-right tabular-nums">{day.collected_orders > 0
                  ? <Link className="text-accent underline-offset-2 hover:underline" href={ordersHref({ tab: "all", date_basis: "collected", from: day.day, to: day.day })}>{day.collected_orders}</Link>
                  : 0}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">{moneyCRC(day.product_cents)}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">{moneyCRC(day.shipping_cents)}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">{moneyCRC(day.reversed_cents)}</TableCell>
                <TableCell className="whitespace-nowrap text-right font-medium tabular-nums">{moneyCRC(day.net_cents)}</TableCell>
              </TableRow>)}
              {days.length === 0 && <TableRow><TableCell colSpan={7}>{t("Não há movimento no período selecionado.")}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <h2 className="font-semibold">{t("O que falta revisar agora")}</h2>
      <p className="text-sm text-text-muted">{t("A fila atual não depende do período acima.")}</p>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-5">
        {orderTabs.filter((tab) => tab !== "all").map((tab) => <Metric key={tab}
          title={t(tabLabels[tab])} value={String(queues[tab])} href={ordersHref({ tab })} />)}
      </div>
    </div>
  );
}

function Metric({ title, value, href }: { title: string; value: string; href?: string }) {
  return <Card>
    <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
    <CardContent className="p-4 pt-0">
      {href ? <Link href={href} aria-label={`${title}: ${value}`} className="break-words text-2xl font-semibold text-accent underline-offset-4 hover:underline">{value}</Link>
        : <p className="break-words text-2xl font-semibold">{value}</p>}
    </CardContent>
  </Card>;
}
