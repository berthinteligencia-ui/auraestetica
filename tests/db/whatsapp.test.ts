import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  await db.query("insert into public.whatsapp_config (clinica_id, status) values ($1,'conectado')", [c.clinicaA]);
  await db.query("insert into public.whatsapp_sessao (clinica_id, chave, valor_cifrado) values ($1,'creds','v1:x')", [c.clinicaA]);
});
afterAll(() => db.close());

describe("conexão e sessão do WhatsApp (só no servidor)", () => {
  it("nenhum papel autenticado nem anônimo lê, grava ou apaga", async () => {
    for (const tabela of ["whatsapp_config", "whatsapp_sessao"]) {
      for (const uid of [c.adminA, c.atendenteA, c.profissionalA, c.financeiroA, c.adminB]) {
        await expect(comoUsuario(db, uid, () => db.query(`select * from public.${tabela}`))).rejects.toThrow(/permission denied/i);
        await expect(comoUsuario(db, uid, () => db.query(`update public.${tabela} set updated_at = now()`))).rejects.toThrow(/permission denied/i);
        await expect(comoUsuario(db, uid, () => db.query(`delete from public.${tabela}`))).rejects.toThrow(/permission denied/i);
      }
      await expect(comoAnonimo(db, () => db.query(`select 1 from public.${tabela}`))).rejects.toThrow(/permission denied/i);
    }
  });

  it("as credenciais da API antiga não existem mais", async () => {
    const r = await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_schema='public' and table_name='whatsapp_config'");
    const cols = r.rows.map((x) => x.column_name);
    expect(cols).toContain("pareado");
    expect(cols.filter((x) => /token|webhook|servidor/.test(x))).toEqual([]);
  });
});
