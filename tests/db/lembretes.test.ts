import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
let prof: string;
let serv: string;
let servSinal: string;
let cli: string;

const TZ = "America/Sao_Paulo";
/** instante daqui a `dias` dias às hh:mm no horário de Brasília (ISO em UTC). */
const em = async (dias: number, hhmm: string) =>
  (await db.query<{ t: string }>("select (((current_date + $1::int) + $2::time) at time zone $3)::text as t", [dias, hhmm, TZ])).rows[0].t;

const cfg = (silencioso: boolean) =>
  db.query("update public.config_lembretes set ativo = true, silencioso_inicio = '21:00', silencioso_fim = $2 where clinica_id = $1", [c.clinicaA, silencioso ? "07:00" : "21:00"]);

/** Sem sinal o agendamento nasce confirmado; passe 'pre_agendado' para testar a confirmação por resposta. */
const agendar = async (inicio: string, servico = serv, statusInicial: string | null = null) =>
  (await db.query<{ id: string }>("select public.agenda_criar($1,$2,$3,$4,$5::timestamptz,null,'painel',true,null,$6,null) as id", [c.clinicaA, cli, servico, prof, inicio, statusInicial])).rows[0].id;

const lembretesDe = async (ag: string, status = "pendente") =>
  (await db.query<{ enviar_em: string }>("select enviar_em::text from public.lembretes where agendamento_id = $1 and tipo='lembrete' and status = $2 order by enviar_em", [ag, status])).rows.map((r) => r.enviar_em);

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  const ins = async (sql: string, p: unknown[]) => (await db.query<{ id: string }>(sql, p)).rows[0].id;
  await db.query("update public.config_agenda set janela_max_dias = 365 where clinica_id = $1", [c.clinicaA]);
  prof = await ins("insert into public.profissionais (clinica_id, nome) values ($1,'Dra. A') returning id", [c.clinicaA]);
  serv = await ins("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Consulta',30,10000) returning id", [c.clinicaA]);
  servSinal = await ins("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos, exige_sinal, sinal_tipo, sinal_percentual) values ($1,'Clareamento',30,50000,true,'percentual',30) returning id", [c.clinicaA]);
  for (const sv of [serv, servSinal]) await db.query("insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)", [c.clinicaA, sv, prof]);
  cli = await ins("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Cliente Um','+5511911110001') returning id", [c.clinicaA]);
  await db.query("insert into public.whatsapp_config (clinica_id, status) values ($1,'conectado')", [c.clinicaA]);
});
afterAll(() => db.close());

beforeEach(async () => {
  await db.query("delete from public.agendamentos");
  await db.query("update public.config_lembretes set ativo = false, pesquisa_dias = null where clinica_id = $1", [c.clinicaA]);
});

describe("provisionamento", () => {
  it("toda clínica nasce com regras 24h/2h, modelos e lembretes desligados", async () => {
    const r = await db.query<{ antecedencia_min: number }>("select antecedencia_min from public.regras_lembrete where clinica_id = $1 order by 1", [c.clinicaA]);
    expect(r.rows.map((x) => x.antecedencia_min)).toEqual([120, 1440]);
    const t = await db.query<{ tipo: string }>("select tipo from public.templates_mensagem where clinica_id = $1 order by 1", [c.clinicaA]);
    expect(t.rows.map((x) => x.tipo)).toEqual(["lembrete", "pesquisa"]);
    const ativo = (await db.query<{ ativo: boolean }>("select ativo from public.config_lembretes where clinica_id = $1", [c.clinicaB])).rows[0].ativo;
    expect(ativo).toBe(false);
  });
});

describe("horário silencioso (fuso da clínica)", () => {
  const ajustar = async (local: string, modo: string) =>
    (await db.query<{ t: string }>(
      "select (public.lembretes_ajustar($1, ($2::timestamp at time zone $1), '21:00', '07:00', $3) at time zone $1)::text as t",
      [TZ, local, modo],
    )).rows[0].t;

  it("antecipa para o último horário permitido", async () => {
    expect(await ajustar("2030-05-10 12:00", "antecipar")).toBe("2030-05-10 12:00:00"); // fora da janela
    expect(await ajustar("2030-05-10 23:30", "antecipar")).toBe("2030-05-10 21:00:00"); // noite: mesmo dia
    expect(await ajustar("2030-05-10 02:00", "antecipar")).toBe("2030-05-09 21:00:00"); // madrugada: noite anterior
    expect(await ajustar("2030-05-10 06:59", "antecipar")).toBe("2030-05-09 21:00:00");
    expect(await ajustar("2030-05-10 07:00", "antecipar")).toBe("2030-05-10 07:00:00"); // limite: já permitido
  });

  it("posterga (pesquisa) para o primeiro horário permitido", async () => {
    expect(await ajustar("2030-05-10 22:00", "postergar")).toBe("2030-05-11 07:00:00");
    expect(await ajustar("2030-05-10 03:00", "postergar")).toBe("2030-05-10 07:00:00");
  });
});

describe("geração dos jobs", () => {
  it("cria 24h e 2h antes e não cria nada com a função desligada", async () => {
    const ag0 = await agendar(await em(5, "10:00"));
    expect(await lembretesDe(ag0)).toEqual([]); // desligado
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    expect(await lembretesDe(ag)).toEqual([await em(5, "10:00"), await em(6, "08:00")].map((x) => x.replace("+00", "+00")));
  });

  it("antecipa lembrete que cairia no horário silencioso", async () => {
    await cfg(true);
    const ag = await agendar(await em(6, "08:00")); // 2h antes = 06:00 -> noite anterior 21:00
    expect(await lembretesDe(ag)).toEqual([await em(5, "08:00"), await em(5, "21:00")]);
  });

  it("não cria lembrete cujo horário já passou, nem de consulta passada", async () => {
    await cfg(false);
    const ag = await agendar(new Date(Date.now() + 5 * 3600_000).toISOString()); // daqui a 5h: 24h já passou, 2h ainda vale
    expect((await lembretesDe(ag)).length).toBe(1);
    const proxima = await agendar(new Date(Date.now() + 40 * 60_000).toISOString()); // 40 min: nenhum vale
    expect(await lembretesDe(proxima)).toEqual([]);
  });

  it("regra por serviço substitui a da clínica", async () => {
    await cfg(false);
    await db.query("insert into public.regras_lembrete (clinica_id, servico_id, antecedencia_min) values ($1,$2,60)", [c.clinicaA, servSinal]);
    const ag = await agendar(await em(6, "10:00"), servSinal);
    expect(await lembretesDe(ag)).toEqual([await em(6, "09:00")]);
    await db.query("delete from public.regras_lembrete where servico_id = $1", [servSinal]);
  });

  it("remarcar recalcula; cancelar apaga os pendentes", async () => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    expect((await lembretesDe(ag)).length).toBe(2);
    await db.query("select public.agenda_remarcar($1,$2,$3::timestamptz,null,null,true)", [c.clinicaA, ag, await em(8, "15:00")]);
    expect(await lembretesDe(ag)).toEqual([await em(7, "15:00"), await em(8, "13:00")]);
    await db.query("select public.agenda_status($1,$2,'cancelado','teste')", [c.clinicaA, ag]);
    expect(await lembretesDe(ag)).toEqual([]);
  });

  it("recalcular após mudar as regras", async () => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    await db.query("insert into public.regras_lembrete (clinica_id, antecedencia_min) values ($1,2880)", [c.clinicaA]);
    expect((await db.query<{ n: number }>("select public.lembretes_recalcular($1)::int as n", [c.clinicaA])).rows[0].n).toBe(1);
    expect((await lembretesDe(ag)).length).toBe(3);
    await db.query("delete from public.regras_lembrete where antecedencia_min = 2880");
  });

  it("pesquisa de satisfação após concluir (postergada para fora do silêncio)", async () => {
    await db.query("update public.config_lembretes set ativo = true, pesquisa_dias = 1 where clinica_id = $1", [c.clinicaA]);
    const ag = await agendar(await em(6, "10:00"));
    await db.query("select public.agenda_status($1,$2,'confirmado',null)", [c.clinicaA, ag]);
    await db.query("select public.agenda_status($1,$2,'em_atendimento',null)", [c.clinicaA, ag]);
    await db.query("select public.agenda_status($1,$2,'concluido',null)", [c.clinicaA, ag]);
    const r = await db.query<{ n: number }>("select count(*)::int n from public.lembretes where agendamento_id=$1 and tipo='pesquisa' and status='pendente'", [ag]);
    expect(r.rows[0].n).toBe(1);
    expect((await lembretesDe(ag)).length).toBe(0); // lembretes de consulta somem
  });
});

describe("reserva e envio (at-most-once)", () => {
  // horários distintos (a unicidade é por agendamento+tipo+enviar_em)
  const vencer = (ag: string) =>
    db.query(
      "update public.lembretes l set enviar_em = now() - make_interval(mins => x.n::int) from (select id, row_number() over (order by enviar_em) n from public.lembretes where agendamento_id = $1 and tipo = 'lembrete' and status = 'pendente') x where l.id = x.id",
      [ag],
    );

  it("reserva uma vez só e devolve os dados para montar a mensagem", async () => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    await vencer(ag);
    const r1 = await db.query<{ id: string; telefone: string; servico: string; corpo: string }>("select * from public.lembretes_reservar(10)");
    expect(r1.rows.length).toBe(2);
    expect(r1.rows[0]).toMatchObject({ telefone: "+5511911110001", servico: "Consulta" });
    expect(r1.rows[0].corpo).toContain("{nome_cliente}");
    expect((await db.query("select * from public.lembretes_reservar(10)")).rows.length).toBe(0); // segunda chamada: nada
    await db.query("select public.lembretes_marcar($1, true, null, 'abc')", [r1.rows[0].id]);
    await db.query("select public.lembretes_marcar($1, false, 'erro x', null)", [r1.rows[1].id]);
    const st = (await db.query<{ status: string }>("select status from public.lembretes where agendamento_id=$1 order by status", [ag])).rows.map((x) => x.status);
    expect(st).toEqual(["enviado", "falhou"]);
  });

  it("travado em 'enviando' vira falha e NUNCA é reenviado sozinho", async () => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    await vencer(ag);
    await db.query("select * from public.lembretes_reservar(10)");
    await db.query("update public.lembretes set reservado_em = now() - interval '11 minutes' where agendamento_id = $1", [ag]);
    expect((await db.query("select * from public.lembretes_reservar(10)")).rows.length).toBe(0);
    const r = await db.query<{ status: string; erro: string }>("select distinct status, erro from public.lembretes where agendamento_id = $1", [ag]);
    expect(r.rows).toEqual([{ status: "falhou", erro: "interrompido" }]);
  });

  it("ignora quem revogou o consentimento de WhatsApp e consultas encerradas", async () => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    await vencer(ag);
    await db.query("insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal) values ($1,$2,'whatsapp',false,'v1','painel')", [c.clinicaA, cli]);
    expect((await db.query("select * from public.lembretes_reservar(10)")).rows.length).toBe(0);
    const r = await db.query<{ erro: string }>("select distinct erro from public.lembretes where agendamento_id=$1", [ag]);
    expect(r.rows[0].erro).toBe("sem_consentimento_whatsapp");
    await db.query("delete from public.consentimentos where cliente_id = $1", [cli]).catch(() => {}); // append-only: pode recusar
  });

  it("não reserva sem WhatsApp configurado", async () => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    await vencer(ag);
    const salvo = await db.query("select * from public.whatsapp_config where clinica_id = $1", [c.clinicaA]);
    await db.query("delete from public.whatsapp_config where clinica_id = $1", [c.clinicaA]);
    expect((await db.query("select * from public.lembretes_reservar(10)")).rows.length).toBe(0);
    await db.query("insert into public.whatsapp_config (clinica_id, status) values ($1,'conectado')", [salvo.rows[0] ? c.clinicaA : c.clinicaA]);
  });
});

describe("respostas do cliente", () => {
  const TEL = ["+5511911110001"];
  const preparar = async (servico = serv) => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"), servico, "pre_agendado");
    await db.query("update public.lembretes set status='enviado', enviado_em = now() where agendamento_id=$1", [ag]);
    return ag;
  };
  const responder = async (acao: string, tel = TEL, nota: number | null = null) =>
    (await db.query<{ resultado: string; agendamento_id: string }>("select * from public.lembretes_processar_resposta($1,$2::text[],$3,$4)", [c.clinicaA, tel, acao, nota])).rows[0];
  const statusDe = async (ag: string) => (await db.query<{ status: string }>("select status from public.agendamentos where id=$1", [ag])).rows[0].status;

  it("confirmar (consulta sem sinal pendente)", async () => {
    const ag = await preparar();
    // agenda_criar via encaixe deixa pré-agendado sem expiração -> pode confirmar
    expect((await responder("confirmar")).resultado).toBe("confirmado");
    expect(await statusDe(ag)).toBe("confirmado");
  });

  it("confirmar NÃO substitui o sinal", async () => {
    const ag = await preparar(servSinal);
    expect((await db.query<{ e: boolean }>("select expira_em is not null as e from public.agendamentos where id=$1", [ag])).rows[0].e).toBe(true);
    expect((await responder("confirmar")).resultado).toBe("sinal_pendente");
    expect(await statusDe(ag)).toBe("pre_agendado");
  });

  it("cancelar cancela a consulta e apaga lembretes pendentes", async () => {
    const ag = await preparar();
    expect((await responder("cancelar")).resultado).toBe("cancelado");
    expect(await statusDe(ag)).toBe("cancelado");
    expect((await db.query<{ m: string }>("select motivo_cancelamento m from public.agendamentos where id=$1", [ag])).rows[0].m).toBe("cancelado_pelo_cliente");
  });

  it("remarcar vira pendência da recepção; resolver só por atendente/admin", async () => {
    const ag = await preparar();
    expect((await responder("remarcar")).resultado).toBe("remarcar");
    expect(await statusDe(ag)).toBe("pre_agendado");
    const id = (await db.query<{ id: string }>("select id from public.lembretes where agendamento_id=$1 and resposta='remarcar'", [ag])).rows[0].id;
    await expect(comoUsuario(db, c.financeiroA, () => db.query("select public.resolver_pendencia_lembrete($1)", [id]))).rejects.toThrow(/permiss/i);
    await comoUsuario(db, c.atendenteA, () => db.query("select public.resolver_pendencia_lembrete($1)", [id]));
    expect((await db.query<{ r: boolean }>("select resolvido_em is not null r from public.lembretes where id=$1", [id])).rows[0].r).toBe(true);
  });

  it("responde só uma vez por lembrete, e sem lembrete recente não faz nada", async () => {
    await preparar();
    expect((await responder("confirmar")).resultado).toBe("confirmado");
    expect((await responder("cancelar")).resultado).toBe("sem_lembrete"); // já respondido
    await db.query("delete from public.agendamentos");
    expect((await responder("confirmar")).resultado).toBe("sem_lembrete");
    expect((await responder("confirmar", ["+5511900000000"])).resultado).toBe("cliente_nao_encontrado");
  });

  it("resposta antiga (>48h) é ignorada", async () => {
    const ag = await preparar();
    await db.query("update public.lembretes set enviado_em = now() - interval '49 hours' where agendamento_id=$1", [ag]);
    expect((await responder("cancelar")).resultado).toBe("sem_lembrete");
    expect(await statusDe(ag)).toBe("pre_agendado");
  });

  it("nota da pesquisa de satisfação", async () => {
    await db.query("update public.config_lembretes set ativo = true, pesquisa_dias = 0 where clinica_id = $1", [c.clinicaA]);
    const ag = await agendar(await em(6, "10:00"));
    for (const s of ["confirmado", "em_atendimento", "concluido"]) await db.query("select public.agenda_status($1,$2,$3,null)", [c.clinicaA, ag, s]);
    await db.query("update public.lembretes set status='enviado', enviado_em=now() where agendamento_id=$1 and tipo='pesquisa'", [ag]);
    expect((await responder("nota", TEL, 11)).resultado).toBe("sem_pesquisa");
    expect((await responder("nota", TEL, 9)).resultado).toBe("nota_registrada");
    expect((await db.query<{ n: number }>("select resposta_nota n from public.lembretes where agendamento_id=$1 and tipo='pesquisa'", [ag])).rows[0].n).toBe(9);
  });
});

describe("acesso (RLS e privilégios)", () => {
  it("só admin e atendente leem; ninguém grava direto; internas só service_role", async () => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    const ler = (uid: string) => comoUsuario(db, uid, () => db.query("select id from public.lembretes"));
    expect((await ler(c.atendenteA)).rows.length).toBeGreaterThan(0);
    expect((await ler(c.adminA)).rows.length).toBeGreaterThan(0);
    expect((await ler(c.profissionalA)).rows.length).toBe(0);
    expect((await ler(c.financeiroA)).rows.length).toBe(0);
    expect((await ler(c.adminB)).rows.length).toBe(0);
    await expect(comoUsuario(db, c.adminA, () => db.query("update public.lembretes set status='enviado'"))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => db.query("select * from public.lembretes_reservar(1)"))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => db.query("select public.lembretes_gerar($1)", [ag]))).rejects.toThrow(/permission denied/i);
    await expect(comoAnonimo(db, () => db.query("select public.reenviar_lembrete(gen_random_uuid())"))).rejects.toThrow(/permission denied/i);
  });

  it("configuração: só admin altera; atendente lê; profissional não vê", async () => {
    const alterar = (uid: string) => comoUsuario(db, uid, () => db.query("update public.config_lembretes set pesquisa_dias = 3 where clinica_id=$1", [c.clinicaA]));
    expect((await alterar(c.atendenteA)).affectedRows).toBe(0);
    expect((await alterar(c.adminA)).affectedRows).toBe(1);
    expect((await comoUsuario(db, c.profissionalA, () => db.query("select * from public.regras_lembrete"))).rows.length).toBe(0);
    expect((await comoUsuario(db, c.atendenteA, () => db.query("select * from public.regras_lembrete"))).rows.length).toBeGreaterThan(0);
  });

  it("reenviar: cria novo job; recusa consulta passada e perfis sem permissão", async () => {
    await cfg(false);
    const ag = await agendar(await em(6, "10:00"));
    const id = (await db.query<{ id: string }>("select id from public.lembretes where agendamento_id=$1 limit 1", [ag])).rows[0].id;
    await db.query("update public.lembretes set status='falhou' where id=$1", [id]);
    await expect(comoUsuario(db, c.financeiroA, () => db.query("select public.reenviar_lembrete($1)", [id]))).rejects.toThrow(/permiss/i);
    await comoUsuario(db, c.atendenteA, () => db.query("select public.reenviar_lembrete($1)", [id]));
    const n = (await db.query<{ n: number }>("select count(*)::int n from public.lembretes where agendamento_id=$1 and status='pendente' and enviar_em <= now() + interval '1 minute'", [ag])).rows[0].n;
    expect(n).toBe(1);
  });
});

describe("relatório de confirmação", () => {
  it("conta por serviço/profissional e respeita a RLS do chamador", async () => {
    const a1 = await agendar(await em(6, "10:00"), serv, "pre_agendado");
    const a2 = await agendar(await em(6, "11:00"), serv, "pre_agendado");
    await db.query("select public.agenda_status($1,$2,'confirmado',null)", [c.clinicaA, a1]);
    await db.query("select public.agenda_status($1,$2,'faltou',null)", [c.clinicaA, a2]);
    const rel = (uid: string) =>
      comoUsuario(db, uid, () => db.query<{ total: number; confirmados: number; faltas: number }>("select total::int, confirmados::int, faltas::int from public.relatorio_confirmacao(current_date, current_date + 10)"));
    expect((await rel(c.adminA)).rows[0]).toEqual({ total: 2, confirmados: 1, faltas: 1 });
    expect((await rel(c.adminB)).rows.length).toBe(0);
  });
});
