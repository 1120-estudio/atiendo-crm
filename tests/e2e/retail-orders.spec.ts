import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, test } from "./helpers/test";
import { lerCreds } from "./helpers/login-admin";
import { credenciaisSupabaseDeTeste, destinoEhLocal } from "../../scripts/lib/env-de-teste";
import { costaRicaToday } from "@/lib/retail-orders/model";

/**
 * O Supabase E2E é descartável. O fluxo inteiro passa pela UI e pela rota real
 * como vendedor. O SQL prepara e limpa só os registros sintéticos e lê o
 * resultado para não confundir aparência de botão com dinheiro efetivo.
 */
test("cria pedido no chat e só conta contraentrega após registrar o dinheiro", async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const env = credenciaisSupabaseDeTeste();
  if (!env.dbUrl || !destinoEhLocal(env.url) || !destinoEhLocal(env.dbUrl)) {
    throw new Error("Pedidos E2E só roda com o banco Supabase local.");
  }
  const db = new pg.Pool({ connectionString: env.dbUrl });
  const creds = lerCreds();
  const agentEmail = creds.users.agent?.email;
  if (!agentEmail) throw new Error("Falta o vendedor de teste.");
  const { rows: [member] } = await db.query<{ organization_id: string; user_id: string }>(`
    select uo.organization_id, uo.user_id from public.user_organizations uo
    join auth.users u on u.id=uo.user_id
    join public.organizations o on o.id=uo.organization_id
    where u.email=$1 and o.slug='e2e-test-org' limit 1
  `, [agentEmail]);
  if (!member) throw new Error("O vendedor E2E não tem organização.");
  const org = member.organization_id;
  const contact = randomUUID();
  const convo = randomUUID();
  const channel = randomUUID();
  const sku = `E2E-${convo.slice(0, 8)}`;
  const customer = `Cliente pedidos ${sku}`;

  try {
    await db.query("insert into public.channel_sessions (id,organization_id,waha_session_name,webhook_secret_encrypted) values ($1,$2,$3,'e2e')",
      [channel, org, `orders-${convo}`]);
    await db.query("insert into public.contacts (id,organization_id,display_name) values ($1,$2,$3)", [contact, org, customer]);
    await db.query(`
      insert into public.conversations (id,organization_id,contact_id,channel_session_id,assigned_to_user_id,last_message_at)
      values ($1,$2,$3,$4,$5,now())
    `, [convo, org, contact, channel, member.user_id]);
    await db.query(`
      insert into public.catalog_products (organization_id,codigo,nome,preco_cents,moeda,controla_estoque)
      values ($1,$2,'Produto de teste',1499000,'CRC',false)
    `, [org, sku]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await page.locator("#email").fill(agentEmail);
    await page.locator("#password").fill(creds.password);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL(/\/app\//);
    await page.goto(`/app/inbox?id=${convo}`);
    await page.getByRole("button", { name: "Pedidos desta conversa" }).click();
    const sheet = page.getByRole("dialog", { name: "Pedidos desta conversa" });
    await expect(sheet.getByText("Não há pedidos nesta conversa.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).not.toBeVisible();
    await page.getByRole("button", { name: "Novo pedido", exact: true }).click();
    await expect(sheet).toBeVisible();
    await sheet.getByLabel("Busque pelo nome ou código do produto").fill(sku);
    await sheet.getByRole("button", { name: "Buscar", exact: true }).click();
    await sheet.getByRole("button", { name: "Adicionar", exact: true }).click();
    await sheet.getByRole("radio", { name: "Pagamento na entrega" }).check();
    await sheet.getByRole("radio", { name: "Retirada na loja" }).check();
    await sheet.getByRole("button", { name: "Criar pedido" }).click();

    const status = async () => {
      const { rows } = await db.query(`
        select o.stage,o.payment_status,count(e.request_id) filter(where e.cash_kind='collection')::int as collections
        from public.retail_orders o left join public.retail_order_events e on e.order_id=o.id and e.organization_id=o.organization_id
        where o.organization_id=$1 and o.conversation_id=$2
        group by o.id
      `, [org, convo]);
      return rows[0];
    };
    const confirm = async (name: string) => {
      await sheet.getByRole("button", { name, exact: true }).click();
      const dialog = page.getByRole("dialog", { name, exact: true });
      await dialog.getByRole("button", { name, exact: true }).click();
    };

    await confirm("Confirmar pedido");
    await expect(sheet.getByText("Não recebido")).toBeVisible();
    await expect.poll(status).toMatchObject({ stage: "confirmed", payment_status: "unpaid", collections: 0 });
    await confirm("Marcar como retirado");
    await expect(sheet.getByText("Entregue")).toBeVisible();
    await expect.poll(status).toMatchObject({ stage: "delivered", payment_status: "unpaid", collections: 0 });

    await sheet.getByRole("button", { name: "Registrar recebimento", exact: true }).click();
    const paymentDialog = page.getByRole("dialog", { name: "Registrar recebimento" });
    const recordCash = paymentDialog.getByRole("button", { name: "Registrar recebimento", exact: true });
    await expect(recordCash).toBeDisabled();
    await paymentDialog.getByRole("checkbox", { name: "Verifiquei o valor que a loja recebeu." }).check();
    await recordCash.click();
    await expect(sheet.getByText("Pago", { exact: true })).toBeVisible();
    await expect.poll(status).toMatchObject({ stage: "delivered", payment_status: "paid", collections: 1 });
    await page.screenshot({ path: testInfo.outputPath("pedido-no-chat-mobile.png"), fullPage: true });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/app/pedidos?view=performance&from=${costaRicaToday()}&to=${costaRicaToday()}`);
    await expect(page.getByRole("heading", { name: "Pedidos", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Pedidos com dinheiro recebido:/ })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("pedidos-desempenho.png"), fullPage: true });
    await page.getByRole("link", { name: /^Pedidos com dinheiro recebido:/ }).click();
    await expect(page.getByRole("heading", { name: new RegExp(customer) })).toBeVisible();
  } finally {
    try {
      await db.query("delete from public.retail_orders where organization_id=$1 and conversation_id=$2", [org, convo]);
      await db.query("delete from public.conversations where organization_id=$1 and id=$2", [org, convo]);
      await db.query("delete from public.contacts where organization_id=$1 and id=$2", [org, contact]);
      await db.query("delete from public.channel_sessions where organization_id=$1 and id=$2", [org, channel]);
      await db.query("delete from public.catalog_products where organization_id=$1 and codigo=$2", [org, sku]);
    } finally {
      await db.end();
    }
  }
});
