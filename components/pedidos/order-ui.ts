import { formatCents } from "@/lib/money";
import { retailTabs, type RetailOrder, type RetailAction, type RetailTab } from "@/lib/retail-orders/model";

export const ordersEndpoint = "/api/v1/retail-orders";
export const orderTabs = retailTabs;
export type OrderTab = RetailTab;
export type OrderAction = RetailAction;

export function parseOrderTab(value: string | null | undefined): OrderTab {
  return orderTabs.find((tab) => tab === value) ?? "confirm";
}

export function primaryOrderAction(order: RetailOrder): OrderAction | null {
  if (order.attention_reason) return "resolve";
  if (order.stage === "cancelled" || order.payment_status === "reversed") return null;
  if (order.stage === "draft") {
    if (order.delivery === "shipping" && (!order.shipping_ready || !order.delivery_message_id)) return "delivery_details";
    if (order.method === "cod") return "confirm";
    return order.receipt_message_id ? "collect" : "receipt";
  }
  if (order.stage === "confirmed") return order.delivery === "pickup" ? "deliver" : "dispatch";
  if (order.stage === "dispatched") return "deliver";
  if (order.stage === "delivered" && order.method === "cod" && order.payment_status === "unpaid") return "collect";
  return null;
}

export const moneyCRC = (cents: number) => formatCents(cents, "CRC");

/**
 * Aceita grupos de milhar com ponto, vírgula ou espaço, e até dois
 * algarismos de centavos com ponto ou vírgula. Não arredonda nem ignora
 * separadores fora dos grupos (ex.: 12.000,999 e 123,4,5 são inválidos).
 */
export function centsFromInput(value: string): number | null {
  const text = value.trim().replace(/[\u00a0\u202f]/g, " ");
  const plain = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text);
  const commaGroups = /^(\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(text);
  const dotGroups = /^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(text);
  const spacedGroups = /^(\d{1,3}(?: \d{3})+)(?:[.,](\d{1,2}))?$/.exec(text);
  const parsed = plain ?? commaGroups ?? dotGroups ?? spacedGroups;
  if (!parsed) return null;
  const major = Number(parsed[1]!.replace(/[,. ]/g, ""));
  const minor = Number((parsed[2] ?? "").padEnd(2, "0"));
  const cents = major * 100 + minor;
  return Number.isSafeInteger(cents) ? cents : null;
}

/** A data do negócio é Costa Rica, não o fuso do navegador de quem registra. */
export function costaRicaInstant(value: string): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return undefined;
  const instant = new Date(`${value}:00-06:00`);
  if (Number.isNaN(instant.getTime())) return undefined;
  return instant.toISOString();
}

export function localOrderDate(iso: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "America/Costa_Rica", dateStyle: "short", timeStyle: "short",
  }).format(new Date(iso));
}
