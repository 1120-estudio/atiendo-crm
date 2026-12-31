import { beforeEach, describe, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import { buscarSeguro, jsonLimitado } from "./http";

const calls = vi.hoisted(() => ({
  lookup: vi.fn(),
  request: vi.fn(),
  destroyed: vi.fn(),
  status: 200,
  options: undefined as Record<string, unknown> | undefined,
}));
vi.mock("node:dns/promises", () => ({ lookup: calls.lookup, default: { lookup: calls.lookup } }));
vi.mock("node:https", () => ({ request: calls.request, default: { request: calls.request } }));

beforeEach(() => {
  calls.lookup.mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  calls.destroyed.mockReset();
  calls.request.mockReset().mockImplementation((_url, options, callback) => {
    calls.options = options;
    const req = {
      once: () => req,
      end: () => {
        const res = new PassThrough();
        const destroy = res.destroy.bind(res);
        res.destroy = () => { calls.destroyed(); return destroy(); };
        Object.assign(res, { statusCode: calls.status, headers: { "content-type": "application/json" } });
        callback(res);
        if (calls.status === 200) res.end('{"ok":true}');
      },
    };
    return req;
  });
  calls.status = 200;
  calls.options = undefined;
});

describe("live Woo HTTPS requests pin the validated IP", () => {
  it("uses the same DNS answer for the TLS connection, not a second resolution", async () => {
    const res = await buscarSeguro("https://store.example/wp-json/wc/v3/products", "Basic test-only", AbortSignal.timeout(1000));
    expect(await jsonLimitado(res)).toEqual({ ok: true });
    expect(calls.lookup).toHaveBeenCalledTimes(1);
    expect(calls.lookup).toHaveBeenCalledWith("store.example", { all: true });
    const pin = calls.options!.lookup as (host: string, opts: unknown, cb: (err: Error | null, ip: string, family: number) => void) => void;
    const callback = vi.fn();
    pin("store.example", {}, callback);
    expect(callback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    expect(calls.options!.headers).toMatchObject({ Authorization: "Basic test-only" });
  });

  it("rejects any private DNS answer before connecting", async () => {
    calls.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }, { address: "192.168.1.20", family: 4 }]);
    await expect(buscarSeguro("https://store.example", undefined, AbortSignal.timeout(1000))).rejects.toThrow("unsafe_url:private_ip");
    expect(calls.request).not.toHaveBeenCalled();
  });

  it("refuses redirects without forwarding credentials", async () => {
    calls.status = 302;
    await expect(buscarSeguro("https://store.example", "Basic test-only", AbortSignal.timeout(1000))).rejects.toThrow("woocommerce_http_302");
    expect(calls.request).toHaveBeenCalledTimes(1);
    expect(calls.destroyed).toHaveBeenCalled();
  });
});
