import { describe, expect, it } from "vitest";
import { costaRicaToday, localRange, retailCommand, retailQuery } from "./model";

describe("retail order inputs and Costa Rica dates", () => {
  const id = "a1111111-0000-4000-a000-aaaaaaaaaaaa";
  it("closes days at 06:00 UTC and excludes the next day", () => {
    expect(costaRicaToday(new Date("2026-12-09T05:59:59Z"))).toBe("2026-12-08");
    expect(costaRicaToday(new Date("2026-12-09T06:00:00Z"))).toBe("2026-12-09");
    expect(localRange("2026-12-08","2026-12-08")).toEqual({ start: "2026-12-08T06:00:00.000Z", end: "2026-12-09T06:00:00.000Z" });
    expect(localRange("2026-12-09","2026-12-08")).toBeNull();
    expect(localRange("2026-01-01","2026-12-08")).toBeNull();
  });
  it("does not trust a price, organization or calculated total", () => {
    const order = { action: "create", request_id: id, conversation_id: id,
      method: "cod", delivery: "pickup", items: [{ sku: "SF100", quantity: 1 }], shipping_cents: 0 };
    expect(retailCommand.safeParse(order).success).toBe(true);
    expect(retailCommand.safeParse({ ...order, total_cents: 1 }).success).toBe(false);
    expect(retailCommand.safeParse({ ...order, organization_id: id }).success).toBe(false);
    expect(retailCommand.safeParse({ ...order, items: [{ sku: "SF100", quantity: 1, price: 1 }] }).success).toBe(false);
  });
  it("requires the reviewed amount and version and keeps date inputs strict", () => {
    const payment = { action: "collect", request_id: id, order_id: id, version: 1 };
    expect(retailCommand.safeParse(payment).success).toBe(false);
    expect(retailCommand.safeParse({ ...payment, amount_cents: 1 }).success).toBe(true);
    expect(retailCommand.safeParse({ ...payment, amount_cents: 100, effective_at: "2026-12-08" }).success).toBe(false);
    expect(retailQuery.safeParse({ date_basis: "collected", from: "2026-02-29" }).success).toBe(false);
  });
});
