import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
let prof: string;
let serv: string;
let numero: string;
const EQUIPE = ["+5573999990000"];
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const um = async (sql: string, p: unknown[] = []) => (await q<{ id: string }>(sql, p))[0].id;
let seq = 0;
/** cliente cuja conversa o assistente passou para a equipe, com o aviso já enviado */
const pedido = async (wa: string) => {
  const cli = await um("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Ana',$2) returning id", [c.clinicaA, `+55119111100${10 + ++seq}`]);
  const conv = await um("insert into public.conversas (clinica_id, cliente_id) values ($1,$2) returning id", [c.clinicaA, cli]);
  await q("select public.conversa_transferir($1, 'Descrição: quinta à tarde')", [conv]);
  await q("update public.alertas set status = 'enviado', provedor_id = $2 where conversa_id = $1", [conv, wa]);
  return conv;
};
const responder = async (citada: string | null, id = `R${++seq}`, tels = EQUIPE, texto: string | null = "v1:quinta 15h") =>
  (await q<{ resultado: string; conversa_id: string | null }>("select * from public.alerta_responder($1,$2::text[],$3,$4,$5)", [c.clinicaA, tels, citada, id, texto]))[0];
const conversa = async (id: string) => (await q<Record<string, unknown>>("select * from public.conversas where id = $1", [id]))[0];
const as15h = async (dias: number) => (await q<{ t: string }>("select (((current_date + $1::int) + time '15:00') at time zone 'America/Sao_Paulo')::text as t", [dias]))[0].t;
const marcar = (conv: string, inicio: string) => um("select public.equipe_agendar($1,$2,$3,$4::timestamptz) as id", [conv, serv, prof, inicio]);

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  prof = await um("insert into public.profissionais (clinica_id, nome) values ($1,'Dra. A') returning id", [c.clinicaA]);
  serv = await um("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos, exige_sinal, sinal_tipo, sinal_percentual) values ($1,'Melasma',30,100,true,'percentual',30) returning id", [c.clinicaA]);
  await q("insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)", [c.clinicaA, serv, prof]);
  for (let d = 0; d < 7; d++) await q("insert into public.horarios_trabalho (clinica_id, profissional_id, dia_semana, hora_inicio, hora_fim) values ($1,$2,$3,'08:00','18:00')", [c.clinicaA, prof, d]);
  await q("update public.config_agente set ativo = true");
});
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec("delete from public.alerta_numeros; delete from public.agendamentos; delete from public.conversas; delete from public.clientes;");
  numero = await um("insert into public.alerta_numeros (clinica_id, nome, telefone_e164, eventos) values ($1,'Rita',$2,'{atendimento}') returning id", [c.clinicaA, EQUIPE[0]]);
});

describe("resposta da equipe ao aviso", () => {
  it("devolve ao assistente a conversa certa, uma única vez", async () => {
    const a = await pedido("W1");
    const b = await pedido("W2");
    expect((await responder(null)).resultado).toBe("varios");
    expect(await responder("W1", "RX")).toEqual({ resultado: "ok", conversa_id: a });
    expect(await conversa(a)).toMatchObject({ modo: "bot", motivo_transbordo: "Descrição: quinta à tarde", equipe_resposta_cifrada: "v1:quinta 15h", equipe_numero_id: numero });
    expect((await conversa(a)).bot_pendente_em).not.toBeNull();
    expect((await conversa(b)).modo).toBe("humano");
    expect((await responder("W1", "RX")).resultado).toBe("repetida");
    await q("update public.conversas set motivo_transbordo = null where id = $1", [a]); // resposta entregue ao cliente
    expect(await responder(null)).toEqual({ resultado: "ok", conversa_id: b });
  });
  it("número não cadastrado, citação de outra coisa e mensagem sem texto não mexem em nada", async () => {
    const a = await pedido("W1");
    expect((await responder("W1", "R", ["+5511900000000"])).resultado).toBe("nao_equipe");
    expect((await responder("W1", "R", EQUIPE, null)).resultado).toBe("sem_texto");
    expect((await conversa(a)).modo).toBe("humano");
  });
  it("depois de uma dúvida o pedido segue aberto, mesmo citando outra mensagem; encerrado, não há a quem responder", async () => {
    const a = await pedido("W1");
    await responder("W1");
    expect(await responder("RESPOSTA-DO-ASSISTENTE")).toEqual({ resultado: "ok", conversa_id: a });
    await q("update public.conversas set motivo_transbordo = null where id = $1", [a]);
    expect((await responder("OUTRA")).resultado).toBe("nao_aviso");
    expect((await responder(null)).resultado).toBe("nao_aviso");
  });
  it("marca confirmado mesmo com sinal, sem duplicar, e respeita o expediente", async () => {
    const a = await pedido("W1");
    const quando = await as15h(5);
    await expect(marcar(a, quando)).rejects.toThrow(/assumiu/);
    await responder("W1");
    const ag = await marcar(a, quando);
    expect(await marcar(a, quando)).toBe(ag);
    expect(await q("select status, expira_em from public.agendamentos")).toEqual([{ status: "confirmado", expira_em: null }]);
    const noite = (await q<{ t: string }>("select ($1::timestamptz + interval '6 hours')::text as t", [quando]))[0].t;
    await expect(marcar(a, noite)).rejects.toThrow();
  });
  it("o horário da equipe só é marcado quando o cliente aceita", async () => {
    const a = await pedido("W1");
    const opcao = (inicio: string, extra = {}) => ({ servico_id: serv, profissional_id: prof, inicio, ...extra });
    const aprovar = (...o: unknown[]) => q("select public.horarios_aprovar($1,$2::jsonb)", [a, JSON.stringify(o)]);
    const aceitar = (n: number) => um("select public.horario_aceitar($1,$2) as id", [a, n]);
    const marcados = () => q("select id, status, inicio = $1::timestamptz as certo from public.agendamentos", [quinta]);
    const [quinta, sexta] = [await as15h(5), await as15h(6)];

    await expect(aprovar(opcao(quinta))).rejects.toThrow(/assumiu/); // sem resposta da equipe
    await responder("W1");
    await expect(aceitar(1)).rejects.toThrow(/Não há horário aprovado/);
    const noite = (await q<{ t: string }>("select ($1::timestamptz + interval '6 hours')::text as t", [quinta]))[0].t;
    await expect(aprovar(opcao(noite))).rejects.toThrow(); // fora do expediente
    await aprovar(opcao(sexta), opcao(quinta));
    expect(await marcados()).toEqual([]);
    expect(await q("select 1 from public.alertas where tipo <> 'atendimento'")).toEqual([]);

    // a resposta da equipe já foi repassada; agora fala o cliente
    await q("update public.conversas set equipe_resposta_cifrada = null, motivo_transbordo = null where id = $1", [a]);
    await expect(aceitar(3)).rejects.toThrow(/Não há horário aprovado/);
    const id = await aceitar(2);
    expect(await marcados()).toEqual([{ id, status: "confirmado", certo: true }]);
    await expect(aceitar(1)).rejects.toThrow(/Não há horário aprovado/); // uma vez só

    // remarcação: a mesma consulta muda de dia
    await q("update public.conversas set equipe_resposta_cifrada = 'v1:sexta' where id = $1", [a]);
    await aprovar(opcao(sexta, { agendamento_id: id }));
    expect(await marcados()).toEqual([{ id, status: "confirmado", certo: true }]);
    expect(await aceitar(1)).toBe(id);
    expect(await marcados()).toEqual([{ id, status: "confirmado", certo: false }]);
  });
  it("se o horário foi ocupado antes do aceite, não marca", async () => {
    const [a, b] = [await pedido("W1"), await pedido("W2")];
    const o = JSON.stringify([{ servico_id: serv, profissional_id: prof, inicio: await as15h(5) }]);
    for (const [x, w] of [[a, "W1"], [b, "W2"]]) {
      await responder(w);
      await q("select public.horarios_aprovar($1,$2::jsonb)", [x, o]);
    }
    await q("select public.horario_aceitar($1,1)", [a]);
    await expect(q("select public.horario_aceitar($1,1)", [b])).rejects.toThrow(/indispon/i);
    await expect(comoUsuario(db, c.adminA, () => q("select public.horario_aceitar($1,1)", [b]))).rejects.toThrow(/permission denied/i);
  });
  it("se alguém assume a conversa, a resposta pendente é descartada", async () => {
    const a = await pedido("W1");
    await responder("W1");
    await q("select public.conversa_transferir($1, 'x')", [a]);
    expect(await conversa(a)).toMatchObject({ equipe_resposta_cifrada: null, equipe_numero_id: null });
    // e a nova dúvida gera novo aviso para a equipe
    expect(await q("select 1 from public.alertas where conversa_id = $1", [a])).toHaveLength(2);
  });
  it("o navegador não chama as funções", async () => {
    await expect(comoUsuario(db, c.adminA, () => responder("W1"))).rejects.toThrow(/permission denied/i);
  });
  it("o arquivo único traz as duas migrations iguais às originais", async () => {
    const { readFileSync } = await import("node:fs");
    const unico = readFileSync("supabase/atualizar-0024-e-0025.sql", "utf8");
    for (const f of ["0024_acoes_mensagens", "0025_resposta_equipe"]) expect(unico).toContain(readFileSync(`supabase/migrations/${f}.sql`, "utf8"));
  });
});
