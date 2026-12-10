"use client";

import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { localOrderDate } from "./order-ui";

type Review = { id: string; conversation_id: string; created_at: string; verified_at: string | null; customer_name: string | null };
const endpoint = "/api/v1/retail-order-reviews";

export function useOrderReviews(organizationId: string, conversationId?: string, page = 1) {
  const search = new URLSearchParams({ page: String(page), ...(conversationId ? { conversation_id: conversationId } : {}) });
  return useQuery({
    queryKey: ["retail-order-reviews", organizationId, search.toString()],
    queryFn: async ({ signal }) => (await apiClient.get<{ data: { reviews: Review[]; total: number } }>(`${endpoint}?${search}`, { signal })).data,
    refetchInterval: 30_000,
  });
}

export function OrderReviews({ organizationId, conversationId, canWrite = false }: {
  organizationId: string; conversationId?: string; canWrite?: boolean;
}) {
  const t = useT();
  const { idioma } = useIdioma();
  const [page,setPage] = useState(1);
  const client = useQueryClient();
  const query = useOrderReviews(organizationId, conversationId, page);
  const mutation = useMutation({
    mutationFn: (review_id: string) => apiClient.post(endpoint, { review_id }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["retail-order-reviews", organizationId] }),
  });
  if (query.isPending) return <p role="status" className="text-sm text-text-muted">{t("Carregando possíveis pedidos…")}</p>;
  if (query.isError) return <div role="alert" className="space-y-2 text-sm">
    <p>{t("Não foi possível carregar os possíveis pedidos.")}</p>
    <Button variant="outline" size="sm" onClick={() => void query.refetch()}>{t("Tentar novamente")}</Button>
  </div>;
  if (!conversationId && page === 1 && !query.data.reviews.length) return <p className="text-sm text-text-muted">{t("Não há possíveis pedidos para verificar.")}</p>;
  if (!query.data.reviews.length && page === 1) return null;
  return <section aria-label={t("Possíveis pedidos")} className="space-y-3">
    {query.data.reviews.map((review) => <Card key={review.id} className="space-y-2 p-3">
      <h3 className="font-medium">{review.verified_at ? t("Pedido verificado") : t("Possível pedido")}{review.customer_name ? ` · ${review.customer_name}` : ""}</h3>
      <p className="text-sm text-text-muted">{localOrderDate(review.verified_at ?? review.created_at, tagDeIdioma(idioma))}</p>
      {!review.verified_at && (!conversationId ?
        <Button asChild variant="outline"><Link href={`/app/inbox?id=${review.conversation_id}`}>{t("Abrir conversa")}</Link></Button>
        : canWrite && <Button disabled={mutation.isPending} onClick={() => mutation.mutate(review.id)}>{t("Marcar como verificado")}</Button>)}
    </Card>)}
    {mutation.isError && <p role="alert" className="text-sm text-error-fg">{t("A verificação não foi salva. Tente novamente.")}</p>}
    {(page > 1 || query.data.total > page * 25) && <div className="flex gap-2">
      <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("Anterior")}</Button>
      <Button variant="outline" size="sm" disabled={query.data.total <= page * 25} onClick={() => setPage(page + 1)}>{t("Próxima")}</Button>
    </div>}
  </section>;
}
