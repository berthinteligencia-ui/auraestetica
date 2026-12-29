import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

/**
 * Escritas diretas em tabela (sem função): sob RLS, uma política faltando faz o
 * UPDATE/DELETE afetar 0 linhas SEM erro. Estes testes conferem as linhas afetadas.
 */
let db: PGlite;
let c: Cenario;
let cli: string;
let serv: string;

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  cli = (await db.query<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Cliente','+5511999990001') returning id", [c.clinicaA])).rows[0].id;
  serv = (await db.query<{ id: string }>("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Consulta',30,10000) returning id", [c.clinicaA])).rows[0].id;
});
afterAll(() => db.close());

const como = comoUsuario;

describe("config_agenda (salvarConfigAgenda)", () => {
  it("admin altera e persiste", async () => {
    const r = await como(db, c.adminA, () => db.query("update public.config_agenda set slot_min = 30, janela_max_dias = 60 where clinica_id = $1", [c.clinicaA]));
    expect(r.affectedRows).toBe(1);
    const v = (await db.query<{ slot_min: number; janela_max_dias: number }>("select slot_min, janela_max_dias from public.config_agenda where clinica_id=$1", [c.clinicaA])).rows[0];
    expect(v).toEqual({ slot_min: 30, janela_max_dias: 60 });
  });

  it("atendente não altera (0 linhas) e admin de outra clínica também não", async () => {
    const a = await como(db, c.atendenteA, () => db.query("update public.config_agenda set slot_min = 5 where clinica_id = $1", [c.clinicaA]));
    expect(a.affectedRows).toBe(0);
    const b = await como(db, c.adminB, () => db.query("update public.config_agenda set slot_min = 5 where clinica_id = $1", [c.clinicaA]));
    expect(b.affectedRows).toBe(0);
    expect((await db.query<{ slot_min: number }>("select slot_min from public.config_agenda where clinica_id=$1", [c.clinicaA])).rows[0].slot_min).toBe(30);
  });
});

describe("bloqueios (criarBloqueio / removerBloqueio)", () => {
  const novo = (uid: string) =>
    como(db, uid, () =>
      db.query<{ id: string }>("insert into public.bloqueios (clinica_id, inicio, fim, tipo, motivo) values ($1, now() + interval '5 days', now() + interval '6 days', 'feriado', 'Teste') returning id", [c.clinicaA]),
    );

  it("atendente cria e remove", async () => {
    const id = (await novo(c.atendenteA)).rows[0].id;
    const r = await como(db, c.atendenteA, () => db.query("delete from public.bloqueios where id = $1", [id]));
    expect(r.affectedRows).toBe(1);
  });

  it("profissional não cria nem remove; admin de outra clínica não remove", async () => {
    const id = (await novo(c.adminA)).rows[0].id;
    await expect(novo(c.profissionalA)).rejects.toThrow();
    expect((await como(db, c.profissionalA, () => db.query("delete from public.bloqueios where id = $1", [id]))).affectedRows).toBe(0);
    expect((await como(db, c.adminB, () => db.query("delete from public.bloqueios where id = $1", [id]))).affectedRows).toBe(0);
    expect((await db.query("select 1 from public.bloqueios where id = $1", [id])).rows).toHaveLength(1);
  });
});

describe("lista_espera (adicionarEspera / atualizarEspera)", () => {
  const nova = (uid: string) =>
    como(db, uid, () => db.query<{ id: string }>("insert into public.lista_espera (clinica_id, cliente_id, servico_id, criado_por) values ($1,$2,$3,$4) returning id", [c.clinicaA, cli, serv, uid]));

  it("atendente adiciona e marca como atendido", async () => {
    const id = (await nova(c.atendenteA)).rows[0].id;
    const r = await como(db, c.atendenteA, () => db.query("update public.lista_espera set status = 'atendido' where id = $1", [id]));
    expect(r.affectedRows).toBe(1);
    expect((await db.query<{ status: string }>("select status from public.lista_espera where id=$1", [id])).rows[0].status).toBe("atendido");
  });

  it("profissional e financeiro não enxergam nem alteram", async () => {
    const id = (await nova(c.adminA)).rows[0].id;
    for (const uid of [c.profissionalA, c.financeiroA, c.adminB]) {
      expect((await como(db, uid, () => db.query("update public.lista_espera set status = 'cancelado' where id = $1", [id]))).affectedRows).toBe(0);
      expect((await como(db, uid, () => db.query("select id from public.lista_espera"))).rows).toHaveLength(0);
    }
  });
});
