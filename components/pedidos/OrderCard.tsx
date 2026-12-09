"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mediaSrc } from "@/components/inbox/media/media-utils";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { tagDeIdioma } from "@/lib/i18n/datas";
import type { RetailOrder } from "@/lib/retail-orders/model";
import { centsFromInput, costaRicaInstant, localOrderDate, moneyCRC, primaryOrderAction, type OrderAction } from "./order-ui";
import { MoneyHelp } from "./MoneyHelp";
import { OrderMessagePicker } from "./OrderMessagePicker";
import { useOrderMutation } from "./use-orders";

const stageLabels: Record<RetailOrder["stage"], string> = {
  draft: "Por confirmar", confirmed: "Confirmado", dispatched: "Despachado", delivered: "Entregue", cancelled: "Cancelado",
};
const actionLabels: Record<OrderAction, string> = {
  delivery_details: "Completar dados de entrega",
  receipt: "Vincular comprovante", confirm: "Confirmar pedido", collect: "Registrar recebimento",
  dispatch: "Marcar como despachado", deliver: "Marcar como entregue", issue: "Sinalizar problema",
  resolve: "Resolver ocorrência", cancel: "Cancelar pedido", reverse: "Registrar estorno", invoice: "Vincular fatura",
};
const descriptions: Partial<Record<OrderAction, string>> = {
  delivery_details: "Confira o endereço no chat e informe o custo combinado de envio.",
  receipt: "Escolha o arquivo recebido. Vincular um comprovante não confirma o pagamento.",
  confirm: "Confira o produto, o total e a forma de entrega. Este pedido ainda não conta como recebido.",
  collect: "Registre apenas o dinheiro que a loja já recebeu. Se o valor não coincidir, o pedido vai para revisão.",
  dispatch: "Use depois de entregar o pacote ao responsável pelo envio.",
  deliver: "Confirme somente se o cliente já recebeu o pedido. A entrega não registra o pagamento.",
  issue: "Descreva o que precisa ser revisado, sem copiar dados pessoais ou bancários.",
  resolve: "Confira se o problema foi resolvido. Isso não confirma pagamento nem entrega.",
  cancel: "O pedido fica no histórico e sai da fila de trabalho.",
  reverse: "Registre somente depois de devolver o valor integral. O pedido e o recebimento original ficam no histórico.",
  invoice: "Digite o número da fatura emitida. Isso não registra cobrança.",
};

function labelOfAction(order: RetailOrder, action: OrderAction) {
  if (action === "collect" && order.method === "prepaid") return "Confirmar pagamento";
  if (action === "deliver" && order.delivery === "pickup") return "Marcar como retirado";
  if (action === "invoice" && order.invoice) return "Alterar número da fatura";
  return actionLabels[action];
}

export function OrderCard({ order, organizationId, inChat, canWrite, canReverse }: {
  order: RetailOrder;
  organizationId: string;
  inChat?: boolean;
  canWrite: boolean;
  canReverse: boolean;
}) {
  const t = useT();
  const locale = tagDeIdioma(useIdioma());
  const [active, setActive] = useState<OrderAction | null>(null);
  const primary = primaryOrderAction(order);
  const shippingReady = order.delivery === "pickup" || (order.shipping_ready && order.delivery_message_id);
  const isTerminal = order.stage === "cancelled" || order.payment_status === "reversed";
  return (
    <Card className="space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words text-sm font-semibold">
            {order.customer_name || t("Cliente")} <span className="font-normal text-text-muted">· #{order.id.slice(0, 8)}</span>
          </h3>
          <p className="mt-1 text-xs text-text-muted">
            {localOrderDate(order.created_at, locale)} · {order.method === "cod" ? t("Pagamento na entrega") : t("Pagamento antecipado")} · {order.delivery === "shipping" ? t("Envio") : t("Retirada na loja")}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-1">
          <Badge variant={isTerminal ? "neutral" : "info"}>{t(stageLabels[order.stage])}</Badge>
          <Badge variant={order.payment_status === "paid" ? "success" : "neutral"}>
            {order.payment_status === "paid" ? t("Pago") : order.payment_status === "reversed" ? t("Estornado") : t("Não recebido")}
          </Badge>
        </div>
      </div>
      <ul className="space-y-1 text-sm">
        {order.items.map((item) => <li key={item.sku} className="flex justify-between gap-3">
          <span className="min-w-0 break-words">{item.quantity} × {item.name} <span className="text-xs text-text-muted">({item.sku})</span></span>
          <span className="shrink-0 tabular-nums">{moneyCRC(item.quantity * item.unit_cents)}</span>
        </li>)}
      </ul>
      <dl className="space-y-1 border-t border-border pt-2 text-sm">
        <div className="flex justify-between gap-2"><dt>{t("Produtos")}</dt><dd>{moneyCRC(order.product_cents)}</dd></div>
        <div className="flex justify-between gap-2"><dt>{t("Envio")}</dt><dd>{shippingReady ? moneyCRC(order.shipping_cents) : t("Por definir")}</dd></div>
        <div className="flex justify-between gap-2 font-semibold"><dt>{t("Total")}</dt><dd>{shippingReady ? moneyCRC(order.total_cents) : t("Por definir")}</dd></div>
        {order.invoice && <div className="flex justify-between gap-2"><dt>{t("Fatura")}</dt><dd className="break-all">{order.invoice}</dd></div>}
      </dl>
      {order.attention_reason && <p className="rounded-md bg-warning-bg p-2 text-sm text-warning-fg">
        <strong>{t("Precisa de atenção")}:</strong> {order.attention_reason === "amount_mismatch"
          ? t("O valor recebido não coincide com o total. Nenhum pagamento foi registrado.")
          : order.attention_reason}
      </p>}
      <div className="flex flex-wrap items-center gap-2">
        {canWrite && primary && <Button onClick={() => setActive(primary)}>{t(labelOfAction(order, primary))}</Button>}
        {order.receipt_message_id && <Button variant="outline" asChild>
          <a href={mediaSrc(order.receipt_message_id)} target="_blank" rel="noopener noreferrer">{t("Abrir comprovante")}</a>
        </Button>}
        {!inChat && order.conversation_id && <Button variant="outline" asChild>
          <Link href={`/app/inbox?id=${order.conversation_id}`}>{t("Abrir conversa")}</Link>
        </Button>}
      </div>
      {canWrite && !isTerminal && (
        <details className="text-sm text-text-muted">
          <summary className="w-fit cursor-pointer rounded-sm px-1 py-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">{t("Mais opções")}</summary>
          <div className="flex flex-wrap gap-1">
            {order.stage !== "draft" && <Button variant="ghost" size="sm" onClick={() => setActive("invoice")}>{t(labelOfAction(order, "invoice"))}</Button>}
            {!order.attention_reason && <Button variant="ghost" size="sm" onClick={() => setActive("issue")}>{t("Sinalizar problema")}</Button>}
            {order.stage === "draft" && order.method === "prepaid" && order.receipt_message_id &&
              <Button variant="ghost" size="sm" onClick={() => setActive("receipt")}>{t("Trocar comprovante")}</Button>}
            {order.payment_status !== "paid" && (order.stage !== "delivered" || canReverse) && <Button variant="ghost" size="sm" onClick={() => setActive("cancel")}>{t("Cancelar pedido")}</Button>}
            {canReverse && order.payment_status === "paid" && <Button variant="ghost" size="sm" onClick={() => setActive("reverse")}>{t("Registrar estorno")}</Button>}
          </div>
        </details>
      )}
      {active && <OrderActionDialog key={`${active}:${order.version}`} order={order} organizationId={organizationId} action={active} onClose={() => setActive(null)} />}
    </Card>
  );
}

function OrderActionDialog({ order, organizationId, action, onClose }: {
  order: RetailOrder;
  organizationId: string;
  action: OrderAction;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const mutation = useOrderMutation(organizationId);
  const [amount, setAmount] = useState(() => (order.total_cents / 100).toFixed(2));
  const [effectiveDate, setEffectiveDate] = useState("");
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState(order.receipt_message_id ?? "");
  const [delivery, setDelivery] = useState(order.delivery_message_id ?? "");
  const [shipping, setShipping] = useState(() => (order.shipping_cents / 100).toFixed(2));
  const [invoice, setInvoice] = useState(order.invoice ?? "");
  const [checked, setChecked] = useState(false);
  const cashAction = action === "collect" || action === "reverse";
  const requireNote = action === "issue" || action === "reverse" || action === "cancel";
  const parsedAmount = centsFromInput(amount);
  const parsedShipping = centsFromInput(shipping);
  const effective = costaRicaInstant(effectiveDate);
  const ready = (!cashAction || (checked && parsedAmount !== null && parsedAmount > 0 && parsedAmount <= 2_100_000_000_000 && (!effectiveDate || effective))) &&
    (!requireNote || note.trim().length >= 3) && (action !== "receipt" || receipt) &&
    (action !== "delivery_details" || (delivery && parsedShipping !== null && parsedShipping <= 100_000_000)) && (action !== "invoice" || invoice.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || mutation.isPending) return;
    mutation.mutate({
      action, order_id: order.id, version: order.version,
      receipt_message_id: action === "receipt" ? receipt : undefined,
      delivery_message_id: action === "delivery_details" ? delivery : undefined,
      shipping_cents: action === "delivery_details" ? parsedShipping : undefined,
      amount_cents: cashAction ? parsedAmount : undefined,
      effective_at: cashAction ? effective : undefined,
      note: requireNote ? note.trim() : undefined,
      invoice: action === "invoice" ? invoice.trim() : undefined,
    }, { onSuccess: onClose });
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{t(labelOfAction(order, action))}</DialogTitle>
        <DialogDescription>{t(descriptions[action] ?? "")}</DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={submit}>
        {action === "receipt" && order.conversation_id && <OrderMessagePicker organizationId={organizationId} conversationId={order.conversation_id}
          kind="receipt" value={receipt} onChange={setReceipt} required disabled={mutation.isPending} />}
        {action === "delivery_details" && <>
          {order.conversation_id && <OrderMessagePicker organizationId={organizationId} conversationId={order.conversation_id}
            kind="delivery" value={delivery} onChange={setDelivery} required disabled={mutation.isPending} />}
          <div className="space-y-2">
            <Label htmlFor={`${id}-shipping`}>{t("Valor do envio (₡)")}</Label>
            <Input id={`${id}-shipping`} value={shipping} onChange={(event) => setShipping(event.target.value)} required inputMode="decimal" maxLength={14} disabled={mutation.isPending} aria-describedby={`${id}-shipping-format`} />
            <MoneyHelp id={`${id}-shipping-format`} invalid={parsedShipping === null || parsedShipping > 100_000_000} />
          </div>
        </>}
        {cashAction && <>
          {action === "collect" && order.method === "prepaid" && order.receipt_message_id &&
            <Button variant="outline" asChild><a href={mediaSrc(order.receipt_message_id)} target="_blank" rel="noopener noreferrer">{t("Abrir comprovante")}</a></Button>}
          <p className="text-sm">{t("Total do pedido")} <strong>{moneyCRC(order.total_cents)}</strong></p>
          <div className="space-y-2">
            <Label htmlFor={`${id}-amount`}>{action === "reverse" ? t("Valor devolvido (₡)") : t("Valor recebido (₡)")}</Label>
            <Input id={`${id}-amount`} value={amount} readOnly={action === "reverse"} onChange={(event) => setAmount(event.target.value)}
              required inputMode="decimal" maxLength={14} disabled={mutation.isPending} aria-describedby={`${id}-amount-format`} />
            <MoneyHelp id={`${id}-amount-format`} invalid={parsedAmount === null || parsedAmount <= 0 || parsedAmount > 2_100_000_000_000} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-date`}>{t("Data e hora do movimento (Costa Rica)")}</Label>
            <Input id={`${id}-date`} type="datetime-local" value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} disabled={mutation.isPending} />
            <p className="text-xs text-text-muted">{t("Se ficar em branco, será usado o horário atual.")}</p>
          </div>
          <Label className="flex items-start gap-2 leading-snug">
            <input type="checkbox" checked={checked} className="mt-0.5" onChange={(event) => setChecked(event.target.checked)} required disabled={mutation.isPending} />
            {action === "reverse" ? t("Verifiquei que o valor já foi devolvido.") : t("Verifiquei o valor que a loja recebeu.")}
          </Label>
        </>}
        {requireNote && <div className="space-y-2">
          <Label htmlFor={`${id}-note`}>{t("Motivo")}</Label>
          <Input id={`${id}-note`} value={note} onChange={(event) => setNote(event.target.value)} minLength={3} maxLength={240} required disabled={mutation.isPending} />
        </div>}
        {action === "invoice" && <div className="space-y-2">
          <Label htmlFor={`${id}-invoice`}>{t("Número da fatura")}</Label>
          <Input id={`${id}-invoice`} value={invoice} onChange={(event) => setInvoice(event.target.value)} maxLength={100} required disabled={mutation.isPending} />
        </div>}
        {mutation.isError && <p role="alert" className="text-sm text-error-fg">{t(mutation.error.message)}</p>}
        <p className="text-xs text-text-muted">{t("Nenhuma mensagem será enviada ao cliente.")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" disabled={mutation.isPending} onClick={onClose}>{t("Voltar")}</Button>
          <Button type="submit" disabled={!ready || mutation.isPending} variant={action === "cancel" || action === "reverse" ? "destructive" : "default"}>
            {mutation.isPending ? t("Salvando…") : t(labelOfAction(order, action))}
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
