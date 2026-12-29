import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
});
afterAll(() => db.close());
beforeEach(() => db.exec("delete from whatsapp_pedidos; delete from whatsapp_motor; delete from whatsapp_situacao"));

const novo = async (extra = "") => (await db.query<{ id: string }>(`insert into whatsapp_pedidos (clinica_id, dados_cifrados${extra ? ", expira_em" : ""}) values ($1, 'x'${extra}) returning id`, [c.clinicaA])).rows[0].id;
const reservar = async (n = 5) => (await db.query<{ id: string }>("select * from whatsapp_pedidos_reservar($1)", [n])).rows.map((l) => l.id);
const cancelar = async (id: string) => (await db.query<{ ok: boolean }>("select whatsapp_pedido_cancelar($1) as ok", [id])).rows[0].ok;
const situacao = async () => (await db.query<{ s: { vivo: boolean; dados: string | null } }>("select whatsapp_situacao_ler($1) as s", [c.clinicaA])).rows[0].s;

describe("fila entre as telas da Vercel e o motor", () => {
  it("cada pedido sai uma vez, na ordem e até o limite", async () => {
    const ids = [await novo(), await novo(), await novo()];
    expect(await reservar(2)).toEqual(ids.slice(0, 2));
    expect(await reservar()).toEqual([ids[2]]);
    expect(await reservar()).toEqual([]);
  });
  it("vencido ou cancelado nunca é executado; iniciado não pode ser cancelado", async () => {
    await novo(", now() - interval '1 second'");
    const cancelado = await novo();
    expect(await cancelar(cancelado)).toBe(true);
    expect(await reservar()).toEqual([]);
    const iniciado = await novo();
    await reservar();
    expect(await cancelar(iniciado)).toBe(false);
  });
  it("sem sinal do motor há 1 minuto, consta desligado; o velho é apagado", async () => {
    expect(await situacao()).toEqual({ vivo: false, dados: null });
    await reservar();
    await db.query("insert into whatsapp_situacao values ($1, 'cifrado')", [c.clinicaA]);
    expect(await situacao()).toEqual({ vivo: true, dados: "cifrado" });
    const velho = await novo();
    await db.exec("update whatsapp_motor set visto_em = now() - interval '61 seconds'; update whatsapp_pedidos set created_at = now() - interval '11 minutes'");
    expect((await situacao()).vivo).toBe(false);
    expect(await reservar()).not.toContain(velho);
    expect((await db.query("select 1 from whatsapp_pedidos")).rows).toHaveLength(0);
    expect((await situacao()).vivo).toBe(true);
  });
  it("ninguém acessa pelo navegador, nem o administrador", async () => {
    const id = await novo();
    for (const sql of ["select * from whatsapp_pedidos", "select * from whatsapp_situacao", "select * from whatsapp_motor", "select * from whatsapp_pedidos_reservar(5)", `select whatsapp_pedido_cancelar('${id}')`, `select whatsapp_situacao_ler('${c.clinicaA}')`]) {
      await expect(comoUsuario(db, c.adminA, () => db.query(sql)), sql).rejects.toThrow(/permission denied/);
      await expect(comoAnonimo(db, () => db.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });
  it("o arquivo de atualização pode rodar de novo", async () => {
    await db.exec(readFileSync("supabase/atualizar-0033.sql", "utf8"));
  });
});
