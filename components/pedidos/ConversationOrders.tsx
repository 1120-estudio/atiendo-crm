"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useT } from "@/hooks/i18n/useT";
import { Receipt } from "@/lib/ui/icons";
import { OrderReviews, useOrderReviews } from "./OrderReviews";
import { OrderCard } from "./OrderCard";
import { OrderCreate } from "./OrderCreate";
import { type OrderList, useOrders } from "./use-orders";

export function ConversationOrders({ conversationId, organizationId, canWrite, canReverse }: {
  conversationId: string;
  organizationId: string;
  canWrite: boolean;
  canReverse: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const reviews = useOrderReviews(organizationId, conversationId);
  const hasPendingReview = reviews.data?.reviews.some(review => !review.verified_at);
  const [startNew, setStartNew] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1">
      <Sheet open={open} onOpenChange={(next) => { setOpen(next); if (!next) setStartNew(false); }}>
        <SheetTrigger asChild>
          <Button variant={hasPendingReview ? "outline" : "ghost"} size="sm"><Receipt aria-hidden />{hasPendingReview ? t("Possível pedido") : t("Pedidos desta conversa")}</Button>
        </SheetTrigger>
        <SheetContent side="right" className="w-full overflow-y-auto sm:w-[min(33rem,100vw)] sm:max-w-none">
          <SheetHeader className="pr-6">
            <SheetTitle>{t("Pedidos desta conversa")}</SheetTitle>
            <SheetDescription>{t("Confira o que falta sem sair da conversa.")}</SheetDescription>
          </SheetHeader>
          {open && <ConversationOrderList
            conversationId={conversationId}
            organizationId={organizationId}
            canWrite={canWrite}
            canReverse={canReverse}
            startNew={startNew}
          />}
        </SheetContent>
      </Sheet>
      {canWrite && <Button variant="outline" size="sm" onClick={() => { setStartNew(true); setOpen(true); }}>
        {t("Novo pedido")}
      </Button>}
      <Button variant="link" size="sm" asChild><Link href="/app/pedidos">{t("Ver fila de pedidos")}</Link></Button>
    </div>
  );
}

function ConversationOrderList({ conversationId, organizationId, canWrite, canReverse, startNew }: {
  conversationId: string; organizationId: string; canWrite: boolean; canReverse: boolean;
  startNew: boolean;
}) {
  const t = useT();
  const [create, setCreate] = useState(startNew);
  const [page, setPage] = useState(1);
  const nextPage = () => setPage((current) => current + 1);
  const query = useOrders<OrderList>(organizationId, new URLSearchParams({
    conversation_id: conversationId, page: String(page),
  }));
  return <div className="mt-4 space-y-4">
    <OrderReviews key={conversationId} organizationId={organizationId} conversationId={conversationId} canWrite={canWrite} />
    {canWrite && !create && !query.isError && !query.isPending && <Button onClick={() => setCreate(true)}>{t("Novo pedido")}</Button>}
    {canWrite && create && query.isSuccess && <OrderCreate organizationId={organizationId} conversationId={conversationId} onClose={() => { setCreate(false); setPage(1); }} />}
    {query.isPending ? <p role="status" className="text-sm text-text-muted">{t("Carregando pedidos…")}</p> :
      query.isError ? <div className="space-y-2">
        <p role="alert" className="text-sm text-error-fg">{t("Não foi possível carregar os pedidos.")}</p>
        <Button variant="outline" onClick={() => void query.refetch()}>{t("Tentar novamente")}</Button>
      </div> : query.data.orders.length === 0 ? <p className="text-sm text-text-muted">{t("Não há pedidos nesta conversa.")}</p> :
      query.data.orders.map((order) => <OrderCard key={order.id} order={order} organizationId={organizationId} inChat
        canWrite={canWrite} canReverse={canReverse} />)}
    {query.data && (query.data.total > 25 || page > 1) && <div className="flex gap-2">
      <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("Anterior")}</Button>
      <Button variant="outline" size="sm" onClick={nextPage} disabled={query.data.total <= page * 25}>{t("Próxima")}</Button>
    </div>}
  </div>;
}
