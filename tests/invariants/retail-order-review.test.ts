import { randomUUID } from "node:crypto";
import { beforeAll, expect, it } from "vitest";
import { GOV_AGENT_A, GOV_AGENT_B, GOV_CONTACT_2, GOV_CONV_AGENT_B, GOV_ORG, GOV_SESSION,
  GOV_VIEWER, countAs, lastLine, seedGov, sql } from "./gov-helpers";

const review = randomUUID();
const msg = randomUUID();
const as = (user: string, org = GOV_ORG) => lastLine(sql(`
  set role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${user}","aal":"aal1"}', false);
  select public.fn_verify_retail_order_review('${org}','${review}');
`));

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.messages(id,organization_id,conversation_id,contact_id,channel_session_id,direction,type,body)
      values('${msg}','${GOV_ORG}','${GOV_CONV_AGENT_B}','${GOV_CONTACT_2}','${GOV_SESSION}','inbound','text','Quiero comprar una');
    insert into public.retail_order_reviews(id,organization_id,conversation_id,source_message_id)
      values('${review}','${GOV_ORG}','${GOV_CONV_AGENT_B}','${msg}');
  `);
});

it("lets only the scoped advisor verify without writing an order or payment", () => {
  const own = "select count(*) from public.retail_order_reviews where id='" + review + "';";
  expect(countAs(GOV_AGENT_B, own)).toBe(1);
  expect(countAs(GOV_AGENT_A, own)).toBe(0);
  expect(as(GOV_AGENT_A)).toBe("f");
  expect(as(GOV_VIEWER)).toBe("f");
  expect(as(GOV_AGENT_B, randomUUID())).toBe("f");
  expect(as(GOV_AGENT_B)).toBe("t");
  expect(lastLine(sql(`select verified_by from public.retail_order_reviews where id='${review}';`))).toBe(GOV_AGENT_B);
  expect(lastLine(sql(`select count(*) from public.retail_orders where conversation_id='${GOV_CONV_AGENT_B}';`))).toBe("0");
});
