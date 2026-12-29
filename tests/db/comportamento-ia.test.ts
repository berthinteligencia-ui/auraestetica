import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
});
afterAll(() => db.close());

it("0034: só o administrador muda o comportamento, e rodar o arquivo de novo não apaga o texto", async () => {
  const mudar = (uid: string) => comoUsuario(db, uid, async () => (await db.query("update public.config_agente set comportamento = 'Calma' returning comportamento")).rows);
  expect(await mudar(c.atendenteA)).toEqual([]);
  expect(await mudar(c.adminA)).toEqual([{ comportamento: "Calma" }]);
  const lf = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n").trimEnd();
  const m = lf("supabase/migrations/0034_comportamento_ia.sql");
  for (const f of ["atualizar-0034", "tudo-em-um"]) expect(lf(`supabase/${f}.sql`)).toContain(m);
  await db.query("update public.config_agente set comportamento = 'Calma' where clinica_id = $1", [c.clinicaA]);
  await db.exec(lf("supabase/atualizar-0034.sql"));
  expect((await db.query("select comportamento from public.config_agente where clinica_id = $1", [c.clinicaA])).rows).toEqual([{ comportamento: "Calma" }]);
  await expect(db.query("update public.config_agente set comportamento = repeat('a', 3001)")).rejects.toThrow(/check constraint/i);
});
