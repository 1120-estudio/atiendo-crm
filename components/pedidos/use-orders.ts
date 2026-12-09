"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { apiClient } from "@/lib/api/client";
import { randomId } from "@/lib/random-id";
import type { RetailOrder } from "@/lib/retail-orders/model";
import { ordersEndpoint } from "./order-ui";

export type OrderList = { orders: RetailOrder[]; page: number; total: number };
export type MessagePointer = { id: string; type: string; sent_at: string };
export function useOrders<T>(organizationId: string, query: URLSearchParams, enabled = true, refresh = true) {
  const search = query.toString();
  return useQuery({
    queryKey: ["retail-orders", organizationId, search],
    queryFn: async ({ signal }) => (await apiClient.get<{ data: T }>(`${ordersEndpoint}?${search}`, { signal })).data,
    enabled,
    refetchInterval: refresh ? 30_000 : false,
  });
}

export function useOrderMessages(organizationId: string, conversationId: string, enabled: boolean) {
  return useOrders<{ messages: MessagePointer[] }>(organizationId, new URLSearchParams({
    view: "messages", conversation_id: conversationId,
  }), enabled, false);
}

export function useOrderMutation(organizationId: string) {
  const qc = useQueryClient();
  // Uma resposta perdida não torna a escrita inexistente. A repetição da mesma
  // operação usa a mesma chave até haver confirmação do servidor.
  const lastAttempt = useRef<{ body: string; requestId: string } | null>(null);
  return useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      const str = JSON.stringify(body);
      if (lastAttempt.current?.body !== str) lastAttempt.current = { body: str, requestId: randomId() };
      return (await apiClient.post<{ data: RetailOrder }>(ordersEndpoint, {
        ...body, request_id: lastAttempt.current.requestId,
      })).data;
    },
    onSuccess: () => {
      lastAttempt.current = null;
      void qc.invalidateQueries({ queryKey: ["retail-orders", organizationId] });
    },
    onError: () => {
      // A segunda aba pode ter avançado o estado ou a resposta se perdido.
      void qc.invalidateQueries({ queryKey: ["retail-orders", organizationId] });
    },
  });
}
