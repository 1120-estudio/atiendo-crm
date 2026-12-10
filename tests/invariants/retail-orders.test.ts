import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  GOV_AGENT_A, GOV_AGENT_B, GOV_CONTACT_1, GOV_CONV_AGENT_B, GOV_CONV_UNASSIGNED, GOV_MANAGER,
  GOV_ORG, GOV_SESSION, GOV_VIEWER, countAs, lastLine, seedGov, sql,
} from "./gov-helpers";

const address = "e0caaa00-0000-4000-8000-000000000001";
const receipt = "e0caaa00-0000-4000-8000-000000000002";
const e = (value: unknown) => "'" + String(value).replaceAll("'", "''") + "'";
const claims = (user: string) => "set role authenticated; select set_config('request.jwt.claims'," +
  e(JSON.stringify({ sub: user, aal: "aal1" })) + ",false);";
const draft = {
  conversation_id: GOV_CONV_UNASSIGNED, method: "cod", delivery: "shipping", delivery_message_id: address,
  items: [{ sku: "E2E-100", quantity: 2 }], shipping_cents: 200000,
};
const command = (user: string, action: string, payload: Record<string, unknown>, request = randomUUID()) =>
  lastLine(sql(claims(user) + "select public.fn_retail_order_command(" +
    [GOV_ORG, request, action, JSON.stringify(payload)].map(e).join(",") + ");"));
const state = (id: string, projection: string) =>
  lastLine(sql("select " + projection + " from public.retail_orders where id=" + e(id) + ";"));

beforeAll(() => {
  seedGov();
  sql("insert into public.catalog_products(organization_id,codigo,nome,moeda,preco_cents,controla_estoque)" +
    " values (" + e(GOV_ORG) + ",'E2E-100','Producto sintético','CRC',1200000,false);");
  const rows = [[address,"text","Entrega de prueba",null],[receipt,"image",null,"synthetic/receipt.webp"]].map(
    ([id,type,body,media]) => [id,GOV_ORG,GOV_CONV_UNASSIGNED,GOV_CONTACT_1,GOV_SESSION,"inbound",type,body,media]
      .map((v) => v === null ? "null" : e(v)).join(","),
  );
  sql("insert into public.messages(id,organization_id,conversation_id,contact_id,channel_session_id,direction,type,body,media_storage_path)" +
    " values (" + rows.join("),(") + ");");
});

describe.sequential("retail orders on deployed schema and RLS", () => {
  it("separates COD delivery from cash; idempotently records and reverses it by local day", () => {
    const first = randomUUID();
    const order_id = command(GOV_AGENT_A, "create", draft, first);
    expect(command(GOV_AGENT_A, "create", draft, first)).toBe(order_id);
    command(GOV_AGENT_A, "confirm", { order_id, version: 1 });
    command(GOV_AGENT_A, "dispatch", { order_id, version: 2 });
    expect(() => command(GOV_AGENT_A, "collect", { order_id, version: 3, amount_cents: 2600000 })).toThrow();
    command(GOV_AGENT_A, "deliver", { order_id, version: 3 });
    expect(state(order_id, "lane")).toBe("collect");
    expect(countAs(GOV_AGENT_A, "select count(*) from public.retail_order_events where order_id=" + e(order_id) + " and cash_kind is not null;")).toBe(0);
    command(GOV_AGENT_A, "collect", { order_id, version: 4, amount_cents: 2400000 });
    expect(state(order_id, "attention_reason")).toBe("amount_mismatch");
    command(GOV_AGENT_A, "resolve", { order_id, version: 5 });
    const request = randomUUID();
    const collect = { order_id, version: 6, amount_cents: 2600000, effective_at: "2026-01-08T05:59:59Z" };
    command(GOV_AGENT_A, "collect", collect, request);
    command(GOV_AGENT_A, "collect", collect, request);
    expect(countAs(GOV_AGENT_A, "select count(*) from public.retail_order_events where order_id=" + e(order_id) + " and cash_kind='collection';")).toBe(1);
    expect(() => command(GOV_AGENT_A, "reverse", { order_id, version: 7, note: "Prueba" })).toThrow();
    command(GOV_MANAGER, "reverse", { order_id, version: 7, note: "Prueba", effective_at: "2026-01-08T06:00:00Z" });
    const days = JSON.parse(lastLine(sql(claims(GOV_MANAGER) +
      "select public.fn_retail_order_performance(" + e(GOV_ORG) + ",'2026-01-07','2026-01-08')->'days';")));
    expect(days[0]).toMatchObject({ day: "2026-01-07", net_cents: 2600000, product_cents: 2400000, shipping_cents: 200000 });
    expect(days[1]).toMatchObject({ day: "2026-01-08", net_cents: -2600000, reversed_cents: 2600000 });
    const audit = lastLine(sql("select count(*) from public.api_audit_log where resource_id=" + e(order_id) +
      " and action='retail_order.collect' and metadata->>'cash_kind'='collection';"));
    expect(audit).toBe("1");
  });

  it("keeps receipt unpaid, denies out-of-scope conversations, and denies direct writes", () => {
    const order_id = command(GOV_AGENT_A, "create", { ...draft, method: "prepaid", receipt_message_id: receipt });
    expect(state(order_id, "lane || ':' || payment_status")).toBe("verify:unpaid");
    expect(() => command(GOV_VIEWER, "collect", { order_id, version: 1, amount_cents: 2600000 })).toThrow();
    expect(() => command(GOV_AGENT_A, "create", { ...draft, conversation_id: GOV_CONV_AGENT_B })).toThrow();
    const denied = "select public.fn_retail_order_command(gen_random_uuid(),gen_random_uuid(),'confirm','{}');";
    expect(() => sql(claims(GOV_AGENT_A) + denied)).toThrow();
    expect(() => sql(claims(GOV_AGENT_A) + "update public.retail_orders set payment_status='paid';")).toThrow();
    expect(() => sql("set role anon; select * from public.retail_orders;")).toThrow();
    sql("update public.conversations set assigned_to_user_id=" + e(GOV_AGENT_B) + " where id=" + e(GOV_CONV_UNASSIGNED) + ";");
    expect(countAs(GOV_AGENT_A, "select count(*) from public.retail_orders where id=" + e(order_id) + ";")).toBe(0);
    expect(countAs(GOV_AGENT_A, "select count(*) from public.retail_order_events where order_id=" + e(order_id) + ";")).toBe(0);
    expect(countAs(GOV_AGENT_B, "select count(*) from public.retail_orders where id=" + e(order_id) + ";")).toBe(1);
  });
});

describe("prepaid draft confirmation followed by a fast attachment", () => {
  it.each(["image", "document", "changed", "cancelled", "caption", "second", "reordered", "equal-time"] as const)(
    "preserves buyer authority and unpaid/idempotent state: %s", (kind) => {
      const contact = randomUUID();
      const conversation = randomUUID();
      const agent = randomUUID();
      const version = randomUUID();
      const source = randomUUID();
      const attachment = randomUUID();
      const equal = kind === "equal-time";
      const outOfOrder = kind === "reordered";
      const changed = kind === "changed" || kind === "cancelled" || outOfOrder;
      const extra = kind === "second";
      const accept = kind === "image" || kind === "document" || equal;
      const rows = [
        [source, "text", "Sí, confirmo", "2026-12-10T00:00:00Z", "2026-12-10T00:00:00Z"],
        ...(changed ? [[randomUUID(), "text", kind === "cancelled" ? "Ya no lo quiero" : "Mejor solo una",
          outOfOrder ? "2026-12-09T23:59:59Z" : "2026-12-10T00:00:01Z", "2026-12-10T00:00:01Z"]] : []),
        [attachment, kind === "document" ? "document" : "image", kind === "caption" ? "Mejor solo una" : null,
          equal ? "2026-12-10T00:00:00Z" : "2026-12-10T00:00:02Z", "2026-12-10T00:00:02Z"],
        ...(extra ? [[randomUUID(), "image", null, "2026-12-10T00:00:03Z", "2026-12-10T00:00:03Z"]] : []),
      ].map(([id, type, body, sent, created]) =>
        [id,GOV_ORG,conversation,contact,GOV_SESSION,"inbound",type,body,sent,created]
          .map((v) => v === null ? "null" : e(v)).join(","),
      );
      sql(`
        insert into public.contacts(id,organization_id,display_name) values (${e(contact)},${e(GOV_ORG)},'QA');
        insert into public.conversations(id,organization_id,contact_id,channel_session_id)
          values (${e(conversation)},${e(GOV_ORG)},${e(contact)},${e(GOV_SESSION)});
        insert into public.ai_agents(id,organization_id,name,system_prompt,operation_mode,config)
          values (${e(agent)},${e(GOV_ORG)},${e('QA agent ' + kind)},'QA','automatic','{"order_drafts_enabled":true}');
        insert into public.ai_agent_versions(id,organization_id,agent_id,version_number,system_prompt,
          provider,model,channel_session_id,status,published_at)
          values (${e(version)},${e(GOV_ORG)},${e(agent)},1,'QA','anthropic','test-model',${e(GOV_SESSION)},'published',now());
        update public.ai_agents set published_version_id=${e(version)} where id=${e(agent)};
        insert into public.messages(id,organization_id,conversation_id,contact_id,channel_session_id,direction,type,body,sent_at,created_at)
          values (${rows.join("),(")});
      `);
      const create = (messageId: string) => lastLine(sql("set role service_role; select coalesce(public.fn_create_agent_order_draft(" +
        [GOV_ORG,conversation,agent,messageId,"prepaid","shipping",JSON.stringify(draft.items)].map(e).join(",") + ")::text,'no draft');"));
      expect(create(attachment)).toBe("no draft");
      const id = create(source);
      if (accept) {
        expect(id).not.toBe("no draft");
        expect(create(source)).toBe(id);
        expect(state(id, "stage || ':' || payment_status")).toBe("draft:unpaid");
        expect(lastLine(sql("select count(*) from public.retail_order_events where order_id=" + e(id) + " and cash_kind is not null;"))).toBe("0");
      } else expect(id).toBe("no draft");
      expect(lastLine(sql("select count(*) from public.retail_orders where conversation_id=" + e(conversation) + ";"))).toBe(accept ? "1" : "0");
    },
  );
});
