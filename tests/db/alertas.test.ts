import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
let prof: string;
let serv: string;
let cliente: string;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const um = async (sql: string, p: unknown[] = []) => (await q<{ id: string }>(sql, p))[0].id;
const tipos = async () => (await q<{ tipo: string }>("select tipo from public.alertas order by created_at")).map((x) => x.tipo);
const numero = (clinica = c.clinicaA, eventos = "{agendamento,cancelamento,remarcacao,atendimento}") =>
  um("insert into public.alerta_numeros (clinica_id, nome, telefone_e164, eventos) values ($1,'Recepção','+5511999990000',$2::text[]) returning id", [clinica, eventos]);
const agendar = (status = "pre_agendado", dias = 3) =>
  um(`insert into public.agendamentos (clinica_id, cliente_id, profissional_id, servico_id, inicio, fim, status, preco_centavos)
      values ($1,$2,$3,$4, date_trunc('day', now()) + make_interval(days => $5, hours => 13), date_trunc('day', now()) + make_interval(days => $5, hours => 13, mins => 30), $6, 100) returning id`, [c.clinicaA, cliente, prof, serv, dias, status]);
const reservar = () => q<{ tipo: string; destino: string; cliente: string; servico: string | null }>("select * from public.alertas_reservar(10)");

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  prof = await um("insert into public.profissionais (clinica_id, nome) values ($1,'Dra. A') returning id", [c.clinicaA]);
  serv = await um("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Limpeza',30,100) returning id", [c.clinicaA]);
  cliente = await um("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Ana','+5511911110001') returning id", [c.clinicaA]);
  for (const cl of [c.clinicaA, c.clinicaB]) await db.query("insert into public.whatsapp_config (clinica_id, status) values ($1,'conectado')", [cl]);
});
afterAll(() => db.close());
beforeEach(async () => {
  for (const t of ["alerta_numeros", "agendamentos", "conversas"]) await db.query(`delete from public.${t}`);
});

describe("avisos da equipe", () => {
  it("um aviso por acontecimento: novo, confirmado, remarcado e cancelado", async () => {
    await numero();
    const a = await agendar();
    await q("update public.agendamentos set status = 'confirmado' where id = $1", [a]);
    await q("update public.agendamentos set inicio = inicio + interval '1 hour', fim = fim + interval '1 hour' where id = $1", [a]);
    await q("update public.agendamentos set status = 'cancelado' where id = $1", [a]);
    expect(await tipos()).toEqual(["agendamento", "confirmacao", "remarcacao", "cancelamento"]);
  });
  it("já criado como confirmado avisa uma vez só; respeita o que o número escolheu e a outra clínica", async () => {
    await numero(c.clinicaA, "{cancelamento}");
    await numero(c.clinicaB);
    const a = await agendar("confirmado");
    expect(await tipos()).toEqual([]);
    await q("update public.alerta_numeros set eventos = '{agendamento}' where clinica_id = $1", [c.clinicaA]);
    await q("delete from public.agendamentos where id = $1", [a]);
    await agendar("confirmado");
    expect(await tipos()).toEqual(["agendamento"]);
  });
  it("conversa que passa para a equipe avisa; a reserva entrega os dados uma única vez", async () => {
    await numero();
    const conv = await um("insert into public.conversas (clinica_id, cliente_id) values ($1,$2) returning id", [c.clinicaA, cliente]);
    await q("update public.conversas set motivo_transbordo = 'Quer botox na quinta' where id = $1", [conv]);
    await q("update public.conversas set motivo_transbordo = 'Quer botox na quinta' where id = $1", [conv]); // mesmo pedido: não repete o aviso
    await agendar();
    expect((await reservar()).map((r) => [r.tipo, r.destino, r.cliente, r.servico])).toEqual([["atendimento", "+5511999990000", "Ana", null], ["agendamento", "+5511999990000", "Ana", "Limpeza"]]);
    expect(await reservar()).toEqual([]);
  });
  it("aviso velho é descartado, não enviado atrasado", async () => {
    await numero();
    await agendar();
    await q("update public.alertas set created_at = now() - interval '7 hours'");
    expect(await reservar()).toEqual([]);
    expect(await q("select status from public.alertas")).toEqual([{ status: "falhou" }]);
  });
  it("o navegador não lê os números nem a fila, nem sendo administrador", async () => {
    for (const sql of ["select * from public.alerta_numeros", "select * from public.alertas", "select * from public.alertas_reservar(1)"])
      await expect(comoUsuario(db, c.adminA, () => q(sql))).rejects.toThrow(/permission denied/i);
  });
});
