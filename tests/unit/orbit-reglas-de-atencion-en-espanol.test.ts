import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { CASES_SYSTEM_BLOCK, TRANSPARENCIA_SYSTEM_BLOCK } from "@/lib/agent-engine/agent/inbound-turn";
import { buildTemporalBlock } from "@/lib/agent-engine/agent/followup-turn";
import { PLATFORM_PLAYBOOK_PATH, upgradeLegacyPlatformPlaybook } from "@/lib/agent-engine/agent/playbook-seed";

const LEGACY = readFileSync("tests/fixtures/playbook-platform/legacy-pt-BR.md", "utf8");
const SPANISH = readFileSync(PLATFORM_PLAYBOOK_PATH, "utf8");

function banco(content: string | undefined, existing = false) {
  const query = vi.fn(async (sql: string, _args?: unknown[]) => {
    if (sql.includes("select v.content")) return { rows: content ? [{ content }] : [] };
    if (sql.includes("select 1")) return { rowCount: existing ? 1 : 0, rows: [] };
    if (sql.includes("insert into")) return { rows: [{ id: "new-version" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  const release = vi.fn();
  const pool = { connect: vi.fn(async () => ({ query, release })) } as unknown as pg.Pool;
  return { pool, query, release };
}

describe("guía de atención heredada y reglas en español", () => {
  it("versiona la guía original sin editarla y apunta a la nueva", async () => {
    const { pool, query, release } = banco(LEGACY);
    await expect(upgradeLegacyPlatformPlaybook(pool)).resolves.toBe("upgraded");
    expect(query.mock.calls.find(([sql]) => sql.includes("insert into"))?.[1]).toEqual([SPANISH]);
    expect(query.mock.calls.find(([sql]) => sql.includes("update playbook_pointers"))?.[1]).toEqual(["new-version"]);
    expect(query.mock.calls.some(([sql]) => sql.includes("update playbook_versions"))).toBe(false);
    expect(release).toHaveBeenCalledOnce();
  });

  it.each([undefined, SPANISH, LEGACY + "\n## Personalizada\nRegla local.\n"])(
    "deja intacta una guía ausente, ya traducida o personalizada",
    async (content) => {
      const { pool, query } = banco(content);
      await expect(upgradeLegacyPlatformPlaybook(pool)).resolves.toBe("kept");
      expect(query.mock.calls.some(([sql]) => /insert into|update playbook_pointers/.test(sql))).toBe(false);
    },
  );

  it("no anula una reversión deliberada del operador", async () => {
    const { pool, query } = banco(LEGACY, true);
    await expect(upgradeLegacyPlatformPlaybook(pool)).resolves.toBe("kept");
    expect(query.mock.calls.some(([sql]) => /insert into|update playbook_pointers/.test(sql))).toBe(false);
  });

  it("separa los hechos de una consulta interna y de una transferencia", () => {
    expect(SPANISH).toContain("No impongas el idioma de esta guía");
    expect(SPANISH).toContain("comparar opciones");
    expect(SPANISH).toContain("Nunca afirmes ser una persona");
    expect(CASES_SYSTEM_BLOCK).toContain("Un caso interno no transfiere");
    expect(CASES_SYSTEM_BLOCK).toContain("Verifica que el caso esté registrado");
    expect(TRANSPARENCIA_SYSTEM_BLOCK).toContain("Responde primero con lo confirmado");
    expect(TRANSPARENCIA_SYSTEM_BLOCK).toContain("no digas que quedó");
  });

  it("un seguimiento por silencio no se convierte en una promesa al cliente", () => {
    const result = buildTemporalBlock({
      now: new Date("2026-12-05T16:00:00Z"),
      lastInbound: { body: "Quiero más información", sentAt: "2026-12-05T14:00:00Z" },
    });
    expect(result).toContain("2 horas");
    expect(result).not.toContain("Compromiso registrado");
    expect(result).toContain('Último mensaje del cliente: "Quiero más información"');
  });
});
