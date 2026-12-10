import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { traduzir } from "@/lib/i18n/dicionario";
import { fail, ok } from "@/lib/api/wrappers";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
const querySchema = z.object({
  conversation_id: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
type ReviewRow = {
  id: string; conversation_id: string; created_at: string; verified_at: string | null;
  conversations: { contacts: { name: string | null; display_name: string | null } | null } | null;
};

export async function GET(req: Request) {
  const role = await requireRole("viewer", { resource: "retail_order" });
  if (!role.ok) return role.response;
  const t = (text: string) => traduzir(text, role.user.idioma);
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return fail("invalid_input", t("Confira os filtros."), 400);
  const { conversation_id: conversation, page } = parsed.data;
  const db = await createClient();
  let query = db.from("retail_order_reviews")
    .select("id,conversation_id,created_at,verified_at,conversations(contacts(name,display_name))", { count: "exact" })
    .eq("organization_id", role.org.orgId);
  query = conversation ? query.eq("conversation_id", conversation) : query.is("verified_at", null);
  const { data, error, count } = await query.order("created_at", { ascending: false })
    .order("id", { ascending: false }).range((page - 1) * 25, page * 25 - 1);
  if (error) return fail("upstream_unavailable", t("Não foi possível carregar os possíveis pedidos."), 503);
  return ok({ total: count ?? 0, reviews: ((data ?? []) as unknown as ReviewRow[])
    .map(({ conversations, ...review }) => ({ ...review, customer_name: nomeDoContato(conversations?.contacts) })) });
}

export async function POST(req: Request) {
  const role = await requireRole("agent", { resource: "retail_order" });
  if (!role.ok) return role.response;
  const t = (text: string) => traduzir(text, role.user.idioma);
  const support = await requireSupportWrite(role.org.orgId);
  if (support) return support;
  const input = z.object({ review_id: z.string().uuid() }).safeParse(await req.json().catch(() => null));
  if (!input.success) return fail("invalid_input", t("Não foi encontrado o pedido a verificar."), 400);
  const db = await createClient();
  const { data, error } = await db.rpc("fn_verify_retail_order_review", {
    p_org: role.org.orgId, p_review: input.data.review_id,
  });
  if (error) return fail("upstream_unavailable", t("Não foi possível salvar a verificação."), 503);
  if (data !== true) return fail("not_found", t("O possível pedido está indisponível."), 404);
  return ok({ verified: true });
}
