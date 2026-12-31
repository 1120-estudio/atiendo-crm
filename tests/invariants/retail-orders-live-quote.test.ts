import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { GOV_AGENT_A, GOV_AGENT_B, GOV_CONV_UNASSIGNED, GOV_ORG, seedGov, sql, lastLine } from "./gov-helpers";
const e = (value: unknown) => "'" + String(value).replaceAll("'", "''") + "'";
const claims = (user: string) => "set role authenticated; select set_config('request.jwt.claims'," +
  e(JSON.stringify({ sub: user, aal: "aal1" })) + ",false);";
const OTHER_ORG = "f3110000-0000-4000-8000-000000000001";
const OTHER_USER = "f3110000-0000-4000-8000-000000000002";
const items = [{ sku: "SF900", quantity: 2 }];
const draft = { conversation_id: GOV_CONV_UNASSIGNED, method: "cod", delivery: "pickup", items, shipping_cents: 0 };
const priced = { items: [{ sku: "SF900", name: "Producto real", unit_cents: 2500, quantity: 2 }], product_cents: 5000 };
const command = (user: string, request: string, payload = draft) =>
  lastLine(sql(claims(user) + "select public.fn_retail_order_command(" +
    [GOV_ORG, request, "create", JSON.stringify(payload)].map(e).join(",") + ");"));
const quote = (request: string, actor = GOV_AGENT_A, expiry = "now()+interval '90 seconds'") =>
  sql("insert into public.retail_order_live_quotes(organization_id,request_id,actor_id,requested_items,priced,expires_at) values (" +
    [GOV_ORG, request, actor, JSON.stringify(items), JSON.stringify(priced)].map(e).join(",") + "," + expiry + ");");
beforeAll(() => {
  seedGov();
  sql("insert into public.organizations(id,slug,legal_name,display_name) values (" +
    e(OTHER_ORG) + ",'live-quote-other','Other test','Other test');" +
    "insert into auth.users(id,email) values (" + e(OTHER_USER) + ",'live-quote-other@invariant.test');" +
    "insert into public.user_organizations(user_id,organization_id,role,accepted_at) values (" +
    [OTHER_USER,OTHER_ORG].map(e).join(",") + ",'agent',now());");
  sql("insert into public.woocommerce_connections(organization_id,url,credentials_enc,webhook_enc,catalog_mode) values (" +
    [GOV_ORG, "https://example.com", "synthetic", "synthetic", "live"].map(e).join(",") + ");");
  sql("insert into public.catalog_products(organization_id,codigo,nome,moeda,preco_cents,controla_estoque) values (" +
    e(GOV_ORG) + ",'SF900','STALE','CRC',999,false);");
});
describe("trusted live order snapshot", () => {
  it("rejects stale local catalogue and blocks browser quote writes", () => {
    const request = randomUUID();
    expect(() => command(GOV_AGENT_A, request)).toThrow();
    quote(request);
    expect(() => sql(claims(GOV_AGENT_A) + "select * from public.retail_order_live_quotes;")).toThrow();
    expect(() => sql(claims(OTHER_USER) + "select * from public.retail_order_live_quotes where organization_id=" + e(GOV_ORG) + ";")).toThrow();
    expect(() => command(OTHER_USER, request)).toThrow();
    expect(() => sql(claims(GOV_AGENT_A) + "insert into public.retail_order_live_quotes(organization_id,request_id,actor_id,requested_items,priced,expires_at) values (" +
      [GOV_ORG, request, GOV_AGENT_A, JSON.stringify(items), JSON.stringify(priced)].map(e).join(",") + ",now()+interval '90 seconds');")).toThrow();
  });
  it("binds quote to actor, quantities, expiry and request; consumes only on successful create", () => {
    const expired = randomUUID();
    quote(expired, GOV_AGENT_A, "now()-interval '1 second'");
    expect(() => command(GOV_AGENT_A, expired)).toThrow();
    const wrongActor = randomUUID();
    quote(wrongActor, GOV_AGENT_B);
    expect(() => command(GOV_AGENT_A, wrongActor)).toThrow();
    const request = randomUUID();
    quote(request);
    expect(() => command(GOV_AGENT_A, request, { ...draft, items: [{ sku: "SF900", quantity: 3 }] })).toThrow();
    const id = command(GOV_AGENT_A, request);
    expect(lastLine(sql("select product_cents from public.retail_orders where id=" + e(id) + ";"))).toBe("5000");
    expect(lastLine(sql("select count(*) from public.retail_order_live_quotes where request_id=" + e(request) + ";"))).toBe("0");
    expect(command(GOV_AGENT_A, request)).toBe(id);
  });
});
