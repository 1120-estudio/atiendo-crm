"use client";

import { useId, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { MoneyHelp } from "./MoneyHelp";
import { OrderMessagePicker } from "./OrderMessagePicker";
import { centsFromInput, moneyCRC } from "./order-ui";
import { useOrderMutation } from "./use-orders";

type CatalogChoice = {
  id: string; nome: string; codigo: string; moeda: string; preco_cents: number;
  ativo: boolean; controla_estoque: boolean; quantidade: number;
};
type Line = { product: CatalogChoice; quantity: string };

export function OrderCreate({ organizationId, conversationId, onClose }: {
  organizationId: string; conversationId: string; onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const [method, setMethod] = useState<"prepaid" | "cod">("prepaid");
  const [delivery, setDelivery] = useState<"shipping" | "pickup">("shipping");
  const [shipping, setShipping] = useState("0");
  const [deliveryMessage, setDeliveryMessage] = useState("");
  const [receipt, setReceipt] = useState("");
  const [draftTerm, setDraftTerm] = useState("");
  const [term, setTerm] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const mutation = useOrderMutation(organizationId);
  const results = useQuery({
    queryKey: ["retail-orders-catalog", organizationId, term],
    enabled: term.length >= 2,
    queryFn: async ({ signal }) => (
      await apiClient.get<{ data: CatalogChoice[] }>(`/api/v1/products?${new URLSearchParams({ busca: term, limit: "12" })}`, { signal })
    ).data.filter((item) => item.ativo && item.moeda === "CRC" && item.preco_cents > 0 && (!item.controla_estoque || item.quantidade > 0)),
  });
  const shippingCents = delivery === "pickup" ? 0 : centsFromInput(shipping);
  const quantitiesValid = lines.every((line) => Number.isInteger(Number(line.quantity)) &&
    Number(line.quantity) > 0 && Number(line.quantity) <= Math.min(99, line.product.controla_estoque ? line.product.quantidade : 99));
  const ready = Boolean(lines.length && quantitiesValid && shippingCents !== null && shippingCents <= 100_000_000
    && (delivery !== "shipping" || deliveryMessage));
  const total = quantitiesValid && shippingCents !== null
    ? lines.reduce((sum, line) => sum + line.product.preco_cents * Number(line.quantity), shippingCents)
    : null;

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || mutation.isPending || shippingCents === null) return;
    mutation.mutate({
      action: "create", conversation_id: conversationId, method, delivery,
      shipping_cents: shippingCents,
      items: lines.map(({ product, quantity }) => ({ sku: product.codigo, quantity: Number(quantity) })),
      delivery_message_id: delivery === "shipping" ? deliveryMessage || undefined : undefined,
      receipt_message_id: method === "prepaid" ? receipt || undefined : undefined,
    }, { onSuccess: onClose });
  }

  return <Card className="space-y-4 p-4">
    <h3 className="font-semibold">{t("Novo pedido")}</h3>
    <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); setTerm(draftTerm.trim()); }}>
      <div className="min-w-0 flex-1 space-y-2">
        <Label htmlFor={`${id}-search`}>{t("Busque pelo nome ou código do produto")}</Label>
        <Input id={`${id}-search`} value={draftTerm} onChange={(e) => setDraftTerm(e.target.value)} maxLength={100} />
      </div>
      <Button variant="outline" type="submit" disabled={draftTerm.trim().length < 2}>{t("Buscar")}</Button>
    </form>
    {term && (
      results.isPending ? <p className="text-sm text-text-muted" role="status">{t("Buscando produtos…")}</p> :
      results.isError ? <p className="text-sm text-error-fg" role="alert">{t("Não foi possível consultar o catálogo.")}</p> :
      results.data?.length ? <ul className="max-h-60 divide-y divide-border overflow-y-auto rounded-md border border-border">
        {results.data.map((product) => {
          const added = lines.some((line) => line.product.id === product.id);
          const add = () => setLines((current) => [...current, { product, quantity: "1" }]);
          return <li key={product.id} className="flex items-center justify-between gap-2 p-2">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{product.nome}</p>
              <p className="text-xs text-text-muted">{product.codigo} · {moneyCRC(product.preco_cents)}</p>
            </div>
            <Button
              type="button" variant="outline" size="sm"
              onClick={add}
              disabled={mutation.isPending || lines.length >= 10 || added}
            >{added ? t("Incluído") : t("Adicionar")}</Button>
          </li>;
        })}
      </ul> : <p className="text-sm text-text-muted" role="status">{t("Nenhum produto disponível para este pedido.")}</p>
    )}
    <form className="space-y-4" onSubmit={create}>
      {lines.length > 0 && <ul className="space-y-2">
        {lines.map((line) => <li key={line.product.id} className="rounded-md border border-border p-3">
          <p className="break-words text-sm font-medium">{line.product.nome} · {line.product.codigo}</p>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor={`${id}-qty-${line.product.id}`}>{t("Quantidade")}</Label>
              <Input id={`${id}-qty-${line.product.id}`} type="number" min={1} max={Math.min(99, line.product.controla_estoque ? line.product.quantidade : 99)}
                required className="w-24" disabled={mutation.isPending} value={line.quantity}
                onChange={(event) => setLines((current) => current.map((item) =>
                  item.product.id === line.product.id ? { ...item, quantity: event.target.value } : item
                ))} />
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => setLines((current) => current.filter((item) => item.product.id !== line.product.id))} disabled={mutation.isPending}>{t("Remover")}</Button>
          </div>
        </li>)}
      </ul>}
      <fieldset disabled={mutation.isPending} className="space-y-2">
        <legend className="mb-2 text-sm font-medium">{t("Como vai pagar?")}</legend>
        <Label className="flex min-h-9 items-center gap-2"><input type="radio" name={`${id}-method`} checked={method === "prepaid"} onChange={() => setMethod("prepaid")} />{t("Pagamento antecipado")}</Label>
        <Label className="flex min-h-9 items-center gap-2"><input type="radio" name={`${id}-method`} checked={method === "cod"} onChange={() => setMethod("cod")} />{t("Pagamento na entrega")}</Label>
      </fieldset>
      <fieldset disabled={mutation.isPending} className="space-y-2">
        <legend className="mb-2 text-sm font-medium">{t("Como vai receber?")}</legend>
        <Label className="flex min-h-9 items-center gap-2"><input type="radio" name={`${id}-delivery`} checked={delivery === "shipping"} onChange={() => setDelivery("shipping")} />{t("Envio")}</Label>
        <Label className="flex min-h-9 items-center gap-2"><input type="radio" name={`${id}-delivery`} checked={delivery === "pickup"} onChange={() => setDelivery("pickup")} />{t("Retirada na loja")}</Label>
      </fieldset>
      {delivery === "shipping" && <>
        <div className="space-y-2">
          <Label htmlFor={`${id}-shipping`}>{t("Valor do envio (₡)")}</Label>
          <Input id={`${id}-shipping`} value={shipping} onChange={(e) => setShipping(e.target.value)} inputMode="decimal" required maxLength={14} disabled={mutation.isPending} aria-describedby={`${id}-shipping-format`} />
          <MoneyHelp id={`${id}-shipping-format`} invalid={shippingCents === null || shippingCents > 100_000_000} />
        </div>
        <OrderMessagePicker organizationId={organizationId} conversationId={conversationId} kind="delivery"
          value={deliveryMessage} onChange={setDeliveryMessage} required disabled={mutation.isPending} />
      </>}
      {method === "prepaid" && <OrderMessagePicker organizationId={organizationId} conversationId={conversationId}
        kind="receipt" value={receipt} onChange={setReceipt} disabled={mutation.isPending} />}
      {lines.length > 0 && total !== null && <p className="text-sm">{t("Total estimado")} <strong>{moneyCRC(total)}</strong></p>}
      {mutation.isError && <p role="alert" className="text-sm text-error-fg">{t(mutation.error.message)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready || mutation.isPending}>{mutation.isPending ? t("Salvando…") : t("Criar pedido")}</Button>
        <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>{t("Voltar")}</Button>
      </div>
    </form>
  </Card>;
}
