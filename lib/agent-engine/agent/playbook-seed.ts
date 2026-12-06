/**
 * Seed da camada PLATFORM do playbook no boot do worker — destrava o primeiro
 * turno de um self-host limpo (sem ele, todo job inbound_turn morre em
 * "ponteiro da camada plataforma ausente").
 *
 * Respeita a regra dura nº 10: se JÁ existe ponteiro global (org null, layer
 * platform), o seed NÃO toca em nada — nem quando o arquivo git diverge do
 * conteúdo apontado. Mover ponteiro é ato deliberado, nunca automático.
 *
 * Concorrência-safe: transação + pg_advisory_xact_lock — dois workers subindo
 * ao mesmo tempo produzem exatamente 1 versão + 1 ponteiro.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type pg from 'pg';

import { validatePlaybookLayerContent } from './playbook';

/** Fonte canônica versionada em git (copiada pro container via `COPY . .`). */
export const PLATFORM_PLAYBOOK_PATH = path.join(
  process.cwd(),
  'lib',
  'agent-engine',
  'playbooks',
  'platform.md',
);

export async function seedPlatformPlaybook(
  pool: pg.Pool,
  opts?: { filePath?: string },
): Promise<'seeded' | 'kept'> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("select pg_advisory_xact_lock(hashtext('playbook_platform_seed'))");
    const existing = await client.query(
      `select 1 from playbook_pointers where organization_id is null and layer = 'platform' limit 1`,
    );
    if ((existing.rowCount ?? 0) > 0) {
      await client.query('commit');
      return 'kept';
    }
    // Arquivo só é lido quando vamos seedar de fato: ponteiro existente não
    // depende da presença do arquivo no ambiente.
    const content = readFileSync(opts?.filePath ?? PLATFORM_PLAYBOOK_PATH, 'utf8');
    validatePlaybookLayerContent(content);
    const { rows } = await client.query<{ id: string }>(
      `insert into playbook_versions (organization_id, layer, content)
       values (null, 'platform', $1)
       returning id`,
      [content],
    );
    const versionId = rows[0]?.id;
    if (versionId === undefined) {
      throw new Error('seed: insert em playbook_versions não devolveu linha');
    }
    await client.query(
      `insert into playbook_pointers (organization_id, layer, version_id)
       values (null, 'platform', $1)`,
      [versionId],
    );
    await client.query('commit');
    return 'seeded';
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// Revisión explícita de contenido, separada del seed inicial. Solo coincide con
// la guía heredada intacta incluida en la versión anterior de Orbit.
const LEGACY_PLATFORM_SHA256 = '21d45c87b6835a951ecbd336849cbeb29435e86904ac7ab7460a1db6a534e915';

export async function upgradeLegacyPlatformPlaybook(pool: pg.Pool): Promise<'upgraded' | 'kept'> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("select pg_advisory_xact_lock(hashtext('playbook_platform_seed'))");
    const current = await client.query<{ content: string }>(
      `select v.content
       from playbook_pointers p
       join playbook_versions v on v.id = p.version_id
       where p.organization_id is null and p.layer = 'platform'
         and v.organization_id is null and v.layer = 'platform'
       for update of p`,
    );
    const previous = current.rows[0]?.content;
    if (!previous || createHash('sha256').update(previous).digest('hex') !== LEGACY_PLATFORM_SHA256) {
      await client.query('commit');
      return 'kept';
    }

    const content = readFileSync(PLATFORM_PLAYBOOK_PATH, 'utf8');
    validatePlaybookLayerContent(content);
    // Una versión española existente indica que la actualización ya ocurrió.
    // No volvemos a aplicar automáticamente una versión revertida por el operador.
    const applied = await client.query(
      `select 1 from playbook_versions
       where organization_id is null and layer = 'platform' and content = $1 limit 1`,
      [content],
    );
    if ((applied.rowCount ?? 0) > 0) {
      await client.query('commit');
      return 'kept';
    }

    const { rows } = await client.query<{ id: string }>(
      `insert into playbook_versions (organization_id, layer, content)
       values (null, 'platform', $1) returning id`,
      [content],
    );
    if (!rows[0]?.id) throw new Error('No se creó la revisión de la guía de plataforma.');
    await client.query(
      `update playbook_pointers set version_id = $1, updated_at = now()
       where organization_id is null and layer = 'platform'`,
      [rows[0].id],
    );
    await client.query('commit');
    return 'upgraded';
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
