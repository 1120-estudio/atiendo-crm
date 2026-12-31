import { randomUUID } from "node:crypto";
import { describe, expect, it, vi, afterAll } from "vitest";
import pg from "pg";
import { lastLine, sql } from "./gov-helpers";
import { prepararArquivoComercial } from "@/lib/arquivos-comerciais/preparar-envio";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
const pool = new pg.Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`, max: 2 });
afterAll(() => pool.end());

describe("commercial_assets — arquivo privado e isolado da organização", () => {
  it("browser roles não têm ACL; bucket não é público", () => {
    expect(lastLine(sql(`select count(*) from information_schema.role_table_grants
      where table_schema='public' and table_name='commercial_assets' and grantee in ('anon','authenticated','PUBLIC');`))).toBe("0");
    expect(lastLine(sql("select public::text from storage.buckets where id='commercial-assets';"))).toBe("false");
    expect(lastLine(sql("select relrowsecurity::text from pg_class where oid='public.commercial_assets'::regclass;"))).toBe("true");
  });

  it("JWT de A e B não lê nem modifica arquivos por PostgREST; preparação só acha A ativo", async () => {
    const a = randomUUID(), b = randomUUID(), assetA = randomUUID(), assetB = randomUUID(), cid = randomUUID();
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'A','A'),($2::uuid,$2::text,'B','B')",[a,b]);
    await pool.query(`insert into commercial_assets(id,organization_id,titulo,categoria,mime,size_bytes,nome_arquivo)
      values ($1,$2,'A arquivo','catalogo','application/pdf',100,'a.pdf'),($3,$4,'B arquivo','catalogo','application/pdf',100,'b.pdf')`,[assetA,a,assetB,b]);
    const copy = vi.fn(async () => true);
    expect(await prepararArquivoComercial(pool,copy,{tenantId:a,conversationId:cid,id:assetA,pedidoCliente:"catalogo"})).toMatchObject({ok:false,code:"arquivo_nao_aprovado"});
    await pool.query("update commercial_assets set ativo=true where id=any($1::uuid[])",[[assetA,assetB]]);
    expect(await prepararArquivoComercial(pool,copy,{tenantId:a,conversationId:cid,id:assetA,pedidoCliente:"catalogo"})).toMatchObject({ok:true});
    expect(await prepararArquivoComercial(pool,copy,{tenantId:b,conversationId:cid,id:assetA,pedidoCliente:"catalogo"})).toMatchObject({ok:false,code:"arquivo_nao_aprovado"});
    expect(await prepararArquivoComercial(pool,copy,{tenantId:a,conversationId:cid,id:assetB,pedidoCliente:"catalogo"})).toMatchObject({ok:false,code:"arquivo_nao_aprovado"});
    expect(copy).toHaveBeenCalledTimes(1);
    for (const org of [a,b]) {
      expect(lastLine(sql(`
        set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${org}"}',false);
        do $$ begin
          begin perform id from public.commercial_assets where organization_id='${a}'; raise exception 'read_not_denied';
          exception when insufficient_privilege then null; end;
          begin perform id from public.commercial_assets where organization_id='${b}'; raise exception 'read_not_denied';
          exception when insufficient_privilege then null; end;
          begin update public.commercial_assets set ativo=false where organization_id='${a}'; raise exception 'write_not_denied';
          exception when insufficient_privilege then null; end;
        end $$;
        reset role;
        select 'blocked';
      `))).toBe("blocked");
    }
  });
});
