import { expect, test } from "./helpers/test";
import { lerCreds, loginComoAdmin } from "./helpers/login-admin";

test("a bandeja alterna entre conversas e casos e mantém o filtro ao voltar", async ({ page }) => {
  test.setTimeout(120_000);
  await loginComoAdmin(page, lerCreds());
  const caso = {
    id: "135e580e-db96-47a1-a36e-cba76b53c601",
    conversation_id: "92934542-a55a-4fd7-9429-b160934c71bd",
    title: "Conferir estoque do item de teste",
    summary: "Confirmar quantidade",
    blocker: "Inventário indisponível",
    status: "resolved",
    kind: "duvida",
    source: "agent",
    opened_at: "2026-11-14T12:00:00.000Z",
    contact_name: "Contato de teste",
    events: [],
  };
  // Exemplo local do fluxo, independente de outro teste resolver um caso real.
  await page.route(/\/api\/v1\/ai\/cases\?status=/, (route) => route.fulfill({
    json: { data: {
      open_count: 0,
      cases: new URL(route.request().url()).searchParams.get("status") === "resolved" ? [caso] : [],
    } },
  }));
  await page.route(new RegExp(`/api/v1/ai/cases/${caso.id}$`), (route) =>
    route.fulfill({ json: { data: caso } }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/inbox?filter=mine");
  const nav = page.getByRole("navigation", { name: "Inbox", exact: true });
  await nav.getByRole("link", { name: "Casos" }).click();
  await expect(page.getByRole("tab", { name: /Abertos/ })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Concluídos" }).click();
  await page.getByRole("button", { name: new RegExp(caso.title) }).click();
  await expect(page.getByRole("button", { name: "Voltar para Casos" })).toBeVisible();
  await page.getByRole("link", { name: "Abrir conversa" }).click();
  await expect(page).toHaveURL(new RegExp(`id=${caso.conversation_id}`));
  await nav.getByRole("link", { name: "Voltar para Casos" }).click();
  await expect(page.getByRole("tab", { name: "Concluídos" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: new RegExp(caso.title) })).toBeVisible();
  await expect(page.getByRole("link", { name: "Abrir conversa" })).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 850 });
  await nav.getByRole("link", { name: "Conversas" }).click();
  await expect(page.getByRole("tab", { name: /^Minhas/ })).toHaveAttribute("aria-selected", "true");
});
