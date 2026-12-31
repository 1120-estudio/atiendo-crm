import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { traduzir } from "@/lib/i18n/dicionario";
import { fail, ok } from "@/lib/api/wrappers";
import { createClient } from "@/lib/supabase/server";
import { discardLiveRetailQuote, LiveRetailProductError, lookupLiveRetailProduct, prepareLiveRetailQuote } from "@/lib/retail-orders/live-quote";
import { costaRicaToday, localRange, retailCommand, retailQuery, type RetailOrder } from "@/lib/retail-orders/model";

export const dynamic = "force-dynamic";
const pageSize = 25;
const fields = "id,conversation_id,method,delivery,delivery_message_id,receipt_message_id,items,product_cents,shipping_cents,total_cents:order_total_cents,shipping_ready,stage,attention_reason,payment_status,invoice,version,created_at,confirmed_at,updated_at,lane,conversations(contact_id,contacts(name,display_name))";

type Db = Awaited<ReturnType<typeof createClient>>;
type JoinedOrder = Omit<RetailOrder, "customer_name"> & { conversations: {
  contacts: { name: string | null; display_name: string | null } | null;
} | null };

function renderOrder({ conversations, ...data }: JoinedOrder): RetailOrder {
  return { ...data, customer_name: nomeDoContato(conversations?.contacts) };
}
function error(t: (text: string) => string) {
  return fail("upstream_unavailable", t("Não foi possível carregar os pedidos. Tente novamente."), 503);
}
async function canSeeChat(db: Db, org: string, id: string) {
  const { data, error } = await db.from("conversations").select("id").eq("organization_id", org).eq("id", id).eq("is_group", false).maybeSingle();
  return { exists: Boolean(data), error };
}

export async function GET(req: Request) {
  const role = await requireRole("viewer", { resource: "retail_order" });
  if (!role.ok) return role.response;
  const t = (text: string) => traduzir(text, role.user.idioma);
  const parsed = retailQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return fail("invalid_input", t("Confira os filtros."), 400);
  const q = parsed.data;
  const db = await createClient();
  const org = role.org.orgId;
  if (q.conversation_id) {
    const chat = await canSeeChat(db, org, q.conversation_id);
    if (chat.error) return error(t);
    if (!chat.exists) return fail("not_found", t("Conversa indisponível."), 404);
  }
  if (q.view === "catalog") {
    if (!q.sku) return fail("invalid_input", t("Informe o código exato."), 400);
    try {
      const live = await lookupLiveRetailProduct(org, q.sku);
      if (live.live) return live.product ? ok(live.product) : fail("not_found", t("Não há produto ativo com esse código."), 404);
    } catch { return error(t); }
    const { data, error: dbError } = await db.from("catalog_products")
      .select("codigo,nome,preco_cents").eq("organization_id", org).eq("codigo", q.sku)
      .eq("moeda", "CRC").eq("ativo", true).or("woo_disponivel.is.null,woo_disponivel.eq.true").gt("preco_cents", 0).maybeSingle();
    if (dbError) return error(t);
    if (!data) return fail("not_found", t("Não há produto ativo com esse código."), 404);
    return ok({ sku: data.codigo, name: data.nome, unit_cents: data.preco_cents });
  }
  if (q.view === "messages") {
    if (!q.conversation_id) return fail("invalid_input", t("Selecione uma conversa."), 400);
    const { data, error: dbError } = await db.from("messages").select("id,type,sent_at")
      .eq("organization_id", org).eq("conversation_id", q.conversation_id)
      .eq("direction", "inbound").is("metadata->>crm_hidden_at", null)
      .or("type.in.(text,location),and(type.in.(image,document),or(media_storage_path.not.is.null,media_url.not.is.null))")
      .order("sent_at", { ascending: false }).limit(75);
    return dbError ? error(t) : ok({ messages: data ?? [] });
  }
  const to = q.to ?? (q.from || costaRicaToday());
  const from = q.from ?? to;
  const range = localRange(from, to);
  if (!range) return fail("invalid_input", t("Escolha um intervalo válido de até 93 dias."), 400);
  if (q.view === "performance") {
    const { data, error: dbError } = await db.rpc("fn_retail_order_performance", {
      p_org: org, p_from: from, p_to: to,
    });
    return dbError ? error(t) : ok(data);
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
  return dbError ? error(t) : ok({
    orders: ((data as unknown as JoinedOrder[] | null) ?? []).map(renderOrder),
    page: q.page, total: count ?? 0,
  });
}

const reasons: Record<string, string> = {
  live_quote_required: "Confira o catálogo ao vivo e tente novamente.",
  invalid_product: "Confira o código, a variação, o preço em colones e o estoque.",
  duplicate_product: "Junte as unidades do mesmo código em uma só linha.",
  invalid_receipt: "O comprovante deve ser uma imagem ou documento desta conversa.",
  invalid_delivery_message: "Selecione uma mensagem de entrega desta conversa.",
  invalid_shipping: "Confira o custo do frete. A retirada não tem frete.",
  invalid_date: "Confira a data e a hora do recebimento.",
  stale_version: "O pedido mudou. Atualize e confira antes de salvar.",
  idempotency_conflict: "Esta ação já foi usada em outro pedido. Atualize antes de tentar novamente.",
  invalid_stage: "Essa etapa ainda não está disponível. Confira o estado e os dados do pedido.",
  invalid_invoice: "Esse número de nota fiscal já está ligado a outro pedido.",
  receipt_already_used: "Esse comprovante já foi vinculado a outro pedido.",
};

export async function POST(req: Request) {
  const role = await requireRole("agent", { resource: "retail_order" });
  if (!role.ok) return role.response;
  const t = (text: string) => traduzir(text, role.user.idioma);
  const support = await requireSupportWrite(role.org.orgId);
  if (support) return support;
  const input = await req.json().catch(() => null);
  const parsed = retailCommand.safeParse(input);
  if (!parsed.success) return fail("invalid_input", t("Confira os dados do pedido."), 400);
  const { action, request_id, ...p_payload } = parsed.data;
  const org = role.org.orgId;
  const db = await createClient();
  const execute = () => db.rpc("fn_retail_order_command", {
    p_org: org, p_request: request_id, p_action: action, p_payload,
  });
  // Check permissions, conversation scope and idempotent replay in the
  // original authenticated command before consulting any external product.
  let result = await execute();
  if (parsed.data.action === "create" && result.error?.message === "live_quote_required") {
    try {
      await prepareLiveRetailQuote(org, role.user.id, request_id, parsed.data.items);
      result = await execute();
    } catch (cause) {
      if (cause instanceof LiveRetailProductError) {
        return fail(cause.message, t(reasons[cause.message] ?? "Confira o código, a variação, o preço em colones e o estoque."), 422);
      }
      return error(t);
    } finally {
      await discardLiveRetailQuote(org, role.user.id, request_id).catch(() => undefined);
    }
  }
  const { data: id, error: dbError } = result;
  if (dbError) {
    const isReceipt = dbError.message.includes("retail_orders_receipt_unique");
    const reason = dbError.code === "23505" ? (isReceipt ? "receipt_already_used" : "invalid_invoice") : dbError.message;
    const status = ({ "42501": 403, P0002: 404, PT409: 409, "23505": 409, "22023": 422 } as Record<string, number>)[dbError.code];
    return status
      ? fail(reason in reasons ? reason : "invalid_order_action", t(reasons[reason] ??
          (status === 404 ? "Pedido indisponível." : status === 403 ? "Você não tem permissão para fazer essa mudança." : "Confira os dados do pedido.")), status)
      : fail("upstream_unavailable", t("Não foi possível confirmar a mudança. Atualize antes de tentar novamente."), 503);
  }
  const { data, error: readError } = await db.from("retail_orders").select(fields)
    .eq("organization_id", org).eq("id", id).maybeSingle();
  return readError || !data
    ? fail("upstream_unavailable", t("Não foi possível ler o estado atualizado. Atualize o pedido antes de tentar novamente."), 503)
    : ok(renderOrder(data as unknown as JoinedOrder), { status: action === "create" ? 201 : 200 });
}
