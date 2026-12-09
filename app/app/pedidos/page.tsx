import { redirect } from "next/navigation";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { tituloNoIdiomaDaInstalacao } from "@/lib/i18n/idiomaDaInstalacao";
import { costaRicaToday } from "@/lib/retail-orders/model";
import { OrdersWorkspace } from "@/components/pedidos/OrdersWorkspace";

export const dynamic = "force-dynamic";
export const metadata = { title: tituloNoIdiomaDaInstalacao("Pedidos") };

export default async function OrdersPage() {
  const user = await requireAuth();
  const organization = await resolveActiveOrg(user);
  if (!organization || !roleAtLeast(organization.role, "viewer")) redirect("/app");
  const canWrite = user.support?.access_mode !== "support_readonly" && roleAtLeast(organization.role, "agent");
  return <OrdersWorkspace
    key={organization.orgId}
    organizationId={organization.orgId}
    today={costaRicaToday()}
    canWrite={canWrite}
    canReverse={canWrite && roleAtLeast(organization.role, "manager")}
  />;
}
