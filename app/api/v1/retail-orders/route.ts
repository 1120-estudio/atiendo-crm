import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { fail, ok } from "@/lib/api/wrappers";
import { createClient } from "@/lib/supabase/server";
import { costaRicaToday, localRange, retailCommand, retailQuery, type RetailOrder } from "@/lib/retail-orders/model";

export const dynamic = "force-dynamic";
const pageSize = 25;
const fields = "id,conversation_id,method,delivery,delivery_message_id,receipt_message_id,items,product_cents,shipping_cents,total_cents,shipping_ready,stage,attention_reason,payment_status,invoice,version,created_at,confirmed_at,updated_at,lane,conversations(contact_id,contacts(name,display_name))";

type Db = Awaited<ReturnType<typeof createClient>>;
type JoinedOrder = Omit<RetailOrder, "customer_name"> & { conversations: {
  contacts: { name: string | null; display_name: string | null } | null;
} | null };

function renderOrder({ conversations, ...data }: JoinedOrder): RetailOrder {
  return { ...data, customer_name: conversations?.contacts?.display_name || conversations?.contacts?.name || null };
}
function error() {
  return fail("upstream_unavailable", "No se pudieron cargar los pedidos. Intenta de nuevo.", 503);
}
async function canSeeChat(db: Db, org: string, id: string) {
  const { data, error } = await db.from("conversations").select("id").eq("organization_id", org).eq("id", id).eq("is_group", false).maybeSingle();
  return { exists: Boolean(data), error };
}

export async function GET(req: Request) {
  const role = await requireRole("viewer", { resource: "retail_order" });
  if (!role.ok) return role.response;
  const parsed = retailQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return fail("invalid_input", "Revisa los filtros.", 400);
  const q = parsed.data;
  const db = await createClient();
  const org = role.org.orgId;
  if (q.conversation_id) {
    const chat = await canSeeChat(db, org, q.conversation_id);
    if (chat.error) return error();
    if (!chat.exists) return fail("not_found", "Conversación no disponible.", 404);
  }
  if (q.view === "catalog") {
    if (!q.sku) return fail("invalid_input", "Indica el código exacto.", 400);
    const { data, error: dbError } = await db.from("catalog_products")
      .select("codigo,nome,preco_cents").eq("organization_id", org).eq("codigo", q.sku)
      .eq("moeda", "CRC").eq("ativo", true).or("woo_disponivel.is.null,woo_disponivel.eq.true").gt("preco_cents", 0).maybeSingle();
    if (dbError) return error();
    if (!data) return fail("not_found", "No hay coincidencia activa con ese código.", 404);
    return ok({ sku: data.codigo, name: data.nome, unit_cents: data.preco_cents });
  }
  if (q.view === "messages") {
    if (!q.conversation_id) return fail("invalid_input", "Selecciona una conversación.", 400);
    const { data, error: dbError } = await db.from("messages").select("id,type,sent_at")
      .eq("organization_id", org).eq("conversation_id", q.conversation_id)
      .eq("direction", "inbound").is("metadata->>crm_hidden_at", null)
      .or("type.in.(text,location),and(type.in.(image,document),or(media_storage_path.not.is.null,media_url.not.is.null))")
      .order("sent_at", { ascending: false }).limit(75);
    return dbError ? error() : ok({ messages: data ?? [] });
  }
  const to = q.to ?? (q.from || costaRicaToday());
  const from = q.from ?? to;
  const range = localRange(from, to);
  if (!range) return fail("invalid_input", "Elige un rango válido de hasta 93 días.", 400);
  if (q.view === "performance") {
    const { data, error: dbError } = await db.rpc("fn_retail_order_performance", {
      p_org: org, p_from: from, p_to: to,
    });
    return dbError ? error() : ok(data);
  }
  const base = q.date_basis === "collected"
    ? db.from("retail_orders").select(fields + ",retail_order_events!inner(id:request_id)", { count: "exact" })
        .eq("retail_order_events.organization_id", org).eq("retail_order_events.cash_kind", "collection")
        .gte("retail_order_events.effective_at", range.start).lt("retail_order_events.effective_at", range.end)
    : db.from("retail_orders").select(fields, { count: "exact" });
  let query = base.eq("organization_id", org);
  if (q.tab !== "all") query = query.eq("lane", q.tab);
  if (q.conversation_id) query = query.eq("conversation_id", q.conversation_id);
  if ((q.from || q.to || q.date_basis === "confirmed") && q.date_basis !== "collected") {
    const column = q.date_basis === "confirmed" ? "confirmed_at" : "created_at";
    query = query.gte(column, range.start).lt(column, range.end);
  }
  const offset = (q.page - 1) * pageSize;
  const { data, count, error: dbError } = await query.order("created_at", { ascending: false })
    .order("id", { ascending: false }).range(offset, offset + pageSize - 1);
  return dbError ? error() : ok({
    orders: ((data as unknown as JoinedOrder[] | null) ?? []).map(renderOrder),
    page: q.page, total: count ?? 0,
  });
}

const reasons: Record<string, string> = {
  invalid_product: "Revisa el código, la variante, el precio en colones y el stock.",
  duplicate_product: "Une las unidades de un mismo código en una sola línea.",
  invalid_receipt: "El comprobante debe ser una imagen o documento de esta conversación.",
  invalid_delivery_message: "Selecciona un mensaje de entrega de esta conversación.",
  invalid_shipping: "Revisa el costo del envío. El retiro no tiene envío.",
  invalid_date: "Revisa la fecha y hora del cobro.",
  stale_version: "El pedido cambió. Actualiza y vuelve a revisar antes de guardar.",
  idempotency_conflict: "Esta acción ya se usó en otro pedido. Actualiza antes de intentar de nuevo.",
  invalid_stage: "Ese paso no está disponible todavía. Revisa el estado y los datos del pedido.",
  invalid_invoice: "Ese número de factura ya está vinculado a otro pedido.",
  receipt_already_used: "Ese comprobante ya se vinculó a otro pedido.",
};

export async function POST(req: Request) {
  const role = await requireRole("agent", { resource: "retail_order" });
  if (!role.ok) return role.response;
  const support = await requireSupportWrite(role.org.orgId);
  if (support) return support;
  const input = await req.json().catch(() => null);
  const parsed = retailCommand.safeParse(input);
  if (!parsed.success) return fail("invalid_input", "Revisa los datos del pedido.", 400);
  const { action, request_id, ...p_payload } = parsed.data;
  const org = role.org.orgId;
  const db = await createClient();
  const { data: id, error: dbError } = await db.rpc("fn_retail_order_command", {
    p_org: org, p_request: request_id, p_action: action, p_payload,
  });
  if (dbError) {
    const isReceipt = dbError.message.includes("retail_orders_receipt_unique");
    const reason = dbError.code === "23505" ? (isReceipt ? "receipt_already_used" : "invalid_invoice") : dbError.message;
    const status = ({ "42501": 403, P0002: 404, PT409: 409, "23505": 409, "22023": 422 } as Record<string, number>)[dbError.code];
    return status
      ? fail(reason in reasons ? reason : "invalid_order_action", reasons[reason] ??
          (status === 404 ? "Pedido no disponible." : status === 403 ? "No tienes permiso para hacer ese cambio." : "Revisa los datos del pedido."), status)
      : fail("upstream_unavailable", "No fue posible confirmar el cambio. Actualiza antes de volver a intentar.", 503);
  }
  const { data, error: readError } = await db.from("retail_orders").select(fields)
    .eq("organization_id", org).eq("id", id).maybeSingle();
  return readError || !data
    ? fail("upstream_unavailable", "No pudimos leer el estado actualizado. Actualiza el pedido antes de intentar de nuevo.", 503)
    : ok(renderOrder(data as unknown as JoinedOrder), { status: action === "create" ? 201 : 200 });
}
