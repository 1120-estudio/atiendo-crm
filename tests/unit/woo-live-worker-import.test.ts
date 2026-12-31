/**
 * The live Woo service is part of the standalone worker's transitive import
 * graph. Vitest and Next resolve "server-only" specially; the actual tsx
 * worker does not. Test the real Node loader, without contacting any shop.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("catálogo ao vivo no runtime do worker", () => {
  it("loads the shared server modules through tsx, without Next or Vitest aliases", () => {
    const script = `
      Promise.all([
        import("./lib/mcp/tools/comercio.ts"),
        import("./lib/agent-engine/agent/woo-media.ts"),
        import("./lib/retail-orders/live-quote.ts")
      ]).then(() => console.log("woo-worker-import-ok"))
        .catch(error => { console.error(error); process.exitCode = 1; });
    `;
    const result = execFileSync(process.execPath, ["--import", "tsx", "--eval", script], {
      cwd: process.cwd(), encoding: "utf8", timeout: 30_000,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        NODE_ENV: "test",
        NEXT_PUBLIC_SUPABASE_URL: "https://test-placeholder.invalid",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-placeholder-anon-key",
        SUPABASE_SERVICE_ROLE_KEY: "test-placeholder-service-role-key",
      },
    });
    expect(result).toContain("woo-worker-import-ok");
  }, 35_000);
});
