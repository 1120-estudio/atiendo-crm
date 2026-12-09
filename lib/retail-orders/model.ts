import { z } from "zod";

export const retailTabs = ["confirm", "verify", "dispatch", "collect", "attention", "all"] as const;
export type RetailTab = (typeof retailTabs)[number];

const uuid = z.uuid();
const money = z.number().int().min(0).max(2_100_000_000_000);
const createOrder = z.object({
  action: z.literal("create"),
  request_id: uuid,
  conversation_id: uuid,
  method: z.enum(["prepaid", "cod"]),
  delivery: z.enum(["shipping", "pickup"]),
  delivery_message_id: uuid.optional(),
  receipt_message_id: uuid.optional(),
  items: z.array(z.object({ sku: z.string().trim().min(1).max(200), quantity: z.number().int().min(1).max(100) }).strict()).min(1).max(20),
  shipping_cents: money.max(100_000_000),
}).strict();

const actOnOrder = z.object({
  action: z.enum(["receipt", "confirm", "collect", "dispatch", "deliver", "issue", "resolve", "cancel", "reverse", "invoice", "delivery_details"]),
  request_id: uuid,
  order_id: uuid,
  version: z.number().int().positive(),
  receipt_message_id: uuid.optional(),
  delivery_message_id: uuid.optional(),
  shipping_cents: money.max(100_000_000).optional(),
  amount_cents: money.optional(),
  effective_at: z.iso.datetime({ offset: true }).optional(),
  note: z.string().trim().min(1).max(240).optional(),
  invoice: z.string().trim().min(1).max(100).optional(),
}).strict().superRefine((value, ctx) => {
  const required = {
    collect: "amount_cents", receipt: "receipt_message_id", issue: "note", cancel: "note",
    reverse: "note", invoice: "invoice", delivery_details: "delivery_message_id",
  } as const;
  const key = required[value.action as keyof typeof required];
  if (key && value[key] === undefined) {
    ctx.addIssue({ code: "custom", path: [key], message: "Required for this action." });
  }
});
export const retailCommand = z.union([createOrder, actOnOrder]);

export const retailQuery = z.object({
  tab: z.enum(retailTabs).default("all"),
  date_basis: z.enum(["created", "confirmed", "collected"]).default("created"),
  view: z.enum(["orders", "messages", "performance", "catalog"]).default("orders"),
  conversation_id: uuid.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  sku: z.string().trim().min(1).max(200).optional(),
}).strict();

export function costaRicaToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Costa_Rica", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function localRange(from: string, to: string) {
  const start = Date.parse(from + "T06:00:00.000Z");
  const end = Date.parse(to + "T06:00:00.000Z");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 92 * 86_400_000) return null;
  return { start: new Date(start).toISOString(), end: new Date(end + 86_400_000).toISOString() };
}

export type RetailAction = z.infer<typeof actOnOrder>["action"];
export type RetailOrder = {
  id: string;
  conversation_id: string | null;
  customer_name: string | null;
  method: "prepaid" | "cod";
  delivery: "shipping" | "pickup";
  delivery_message_id: string | null;
  receipt_message_id: string | null;
  items: { sku: string; name: string; quantity: number; unit_cents: number }[];
  product_cents: number;
  shipping_cents: number;
  shipping_ready: boolean;
  total_cents: number;
  stage: "draft" | "confirmed" | "dispatched" | "delivered" | "cancelled";
  attention_reason: string | null;
  payment_status: "unpaid" | "paid" | "reversed";
  invoice: string | null;
  version: number;
  created_at: string;
  confirmed_at: string | null;
  updated_at: string;
  lane: Exclude<RetailTab, "all"> | "done";
};
export type RetailPerformance = {
  days: { day: string; confirmed_orders: number; collected_orders: number; product_cents: number; shipping_cents: number; reversed_cents: number; net_cents: number }[];
  queues: Record<Exclude<RetailTab, "all">, number>;
};
