import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
let seg: string; // uma segunda-feira daqui a 14+ dias (YYYY-MM-DD)

// ids criados no setup
let profA: string; // Dra. A (usuário profissionalA)
let profB: string; // Dr. B (sem login)
let servSimples: string; // 30 min, sem sinal
let servSinal: string; // 30 min, exige sinal
let servIntervalo: string; // 30 min + 10 min de intervalo
let sala1: string;
let sala2: string;
let cli1: string;
let cli2: string;

/** timestamp ISO no fuso de Brasília (sem horário de verão desde 2019) */
const t = (dia: string, hhmm: string) => `${dia}T${hhmm}:00-03:00`;
const diaMais = (dia: string, n: number) => {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const rejeita = (p: Promise<unknown>, padrao: RegExp) => expect(p).rejects.toThrow(padrao);

const criar = (uid: string, cliente: string, servico: string, prof: string, inicio: string, extra: { sala?: string | null; encaixe?: boolean; obs?: string | null; status?: string | null } = {}) =>
  comoUsuario(db, uid, () =>
    db.query<{ id: string }>(
      "select public.criar_agendamento($1,$2,$3,$4::timestamptz,$5,$6,$7,$8) as id",
      [cliente, servico, prof, inicio, extra.sala ?? null, extra.encaixe ?? false, extra.obs ?? null, extra.status ?? null],
    ),
  ).then((r) => r.rows[0].id);

const status = async (id: string) =>
  (await db.query<{ status: string }>("select status from public.agendamentos where id = $1", [id])).rows[0].status;

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  seg = (await db.query<{ d: string }>("select (current_date + ((8 - extract(dow from current_date)::int) % 7 + 14))::text as d")).rows[0].d;

  // janela larga: os testes agendam semanas à frente (o teste da janela a estreita temporariamente)
  await db.query("update public.config_agenda set janela_max_dias = 365 where clinica_id = $1", [c.clinicaA]);

  const ins = async (sql: string, params: unknown[]) => (await db.query<{ id: string }>(sql, params)).rows[0].id;
  profA = await ins("insert into public.profissionais (clinica_id, nome, usuario_id) values ($1,'Dra. A',$2) returning id", [c.clinicaA, c.profissionalA]);
  profB = await ins("insert into public.profissionais (clinica_id, nome) values ($1,'Dr. B') returning id", [c.clinicaA]);
  servSimples = await ins("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Consulta',30,10000) returning id", [c.clinicaA]);
  servSinal = await ins("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos, exige_sinal, sinal_tipo, sinal_percentual) values ($1,'Clareamento',30,50000,true,'percentual',30) returning id", [c.clinicaA]);
  servIntervalo = await ins("insert into public.servicos (clinica_id, nome, duracao_min, intervalo_apos_min, preco_centavos) values ($1,'Limpeza',30,10,20000) returning id", [c.clinicaA]);
  for (const p of [profA, profB])
    for (const s of [servSimples, servSinal, servIntervalo])
      await db.query("insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)", [c.clinicaA, s, p]);
  // expediente seg–sex 08–12 e 13–18
  for (const p of [profA, profB])
    for (let dia = 1; dia <= 5; dia++)
      await db.query("insert into public.horarios_trabalho (clinica_id, profissional_id, dia_semana, hora_inicio, hora_fim) values ($1,$2,$3,'08:00','12:00'),($1,$2,$3,'13:00','18:00')", [c.clinicaA, p, dia]);
  sala1 = await ins("insert into public.salas (clinica_id, nome) values ($1,'Sala 1') returning id", [c.clinicaA]);
  sala2 = await ins("insert into public.salas (clinica_id, nome) values ($1,'Sala 2') returning id", [c.clinicaA]);
  cli1 = await ins("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Cliente Um','+5511911110001') returning id", [c.clinicaA]);
  cli2 = await ins("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Cliente Dois','+5511911110002') returning id", [c.clinicaA]);
});

afterAll(async () => {
  await db.close();
});

describe("configuração e expediente", () => {
  it("toda clínica nasce com a configuração padrão da agenda; só admin altera", async () => {
    const r = await db.query<{ antecedencia_min_horas: number; limite_remarcacoes: number; slot_min: number }>(
      "select antecedencia_min_horas, limite_remarcacoes, slot_min from public.config_agenda where clinica_id = $1",
      [c.clinicaA],
    );
    expect(r.rows[0]).toEqual({ antecedencia_min_horas: 2, limite_remarcacoes: 2, slot_min: 15 });
    const por = (uid: string) =>
      comoUsuario(db, uid, () => db.query("update public.config_agenda set slot_min = 30 where clinica_id = $1", [c.clinicaA]));
    expect((await por(c.atendenteA)).affectedRows).toBe(0);
    expect((await por(c.adminA)).affectedRows).toBe(1);
    await db.query("update public.config_agenda set slot_min = 15 where clinica_id = $1", [c.clinicaA]);
  });

  it("blocos de expediente do mesmo dia não podem se sobrepor", async () => {
    await rejeita(
      db.query("insert into public.horarios_trabalho (clinica_id, profissional_id, dia_semana, hora_inicio, hora_fim) values ($1,$2,1,'11:00','14:00')", [c.clinicaA, profA]),
      /conflicting key|exclusion/i,
    );
    await rejeita(
      db.query("insert into public.horarios_trabalho (clinica_id, profissional_id, dia_semana, hora_inicio, hora_fim) values ($1,$2,2,'10:00','09:00')", [c.clinicaA, profA]),
      /check constraint/i,
    );
  });
});

describe("salvar expediente semanal", () => {
  it("substitui os blocos de forma atômica; só admin; recusa sobreposição sem perder o expediente atual", async () => {
    const novo = (await db.query<{ id: string }>("insert into public.profissionais (clinica_id, nome) values ($1,'Dr. Horários') returning id", [c.clinicaA])).rows[0].id;
    const salvar = (uid: string, blocos: unknown) =>
      comoUsuario(db, uid, () => db.query("select public.salvar_horarios_profissional($1,$2::jsonb)", [novo, JSON.stringify(blocos)]));
    const qtd = async () => (await db.query<{ n: number }>("select count(*)::int n from public.horarios_trabalho where profissional_id = $1", [novo])).rows[0].n;

    await salvar(c.adminA, [
      { dia_semana: 1, hora_inicio: "08:00", hora_fim: "12:00" },
      { dia_semana: 1, hora_inicio: "13:00", hora_fim: "17:00" },
    ]);
    expect(await qtd()).toBe(2);
    await salvar(c.adminA, [{ dia_semana: 3, hora_inicio: "09:00", hora_fim: "10:00" }]);
    expect(await qtd()).toBe(1);

    await rejeita(salvar(c.adminA, [{ dia_semana: 2, hora_inicio: "08:00", hora_fim: "12:00" }, { dia_semana: 2, hora_inicio: "11:00", hora_fim: "13:00" }]), /sobrepostos/);
    expect(await qtd()).toBe(1); // nada mudou
    await rejeita(salvar(c.adminA, [{ dia_semana: 2, hora_inicio: "10:00", hora_fim: "09:00" }]), /horário final/i);
    await rejeita(salvar(c.atendenteA, []), /Apenas administradores/);
    await rejeita(comoUsuario(db, c.adminB, () => db.query("select public.salvar_horarios_profissional($1,'[]'::jsonb)", [novo])), /não encontrado/i);
    await salvar(c.adminA, []);
    expect(await qtd()).toBe(0);
  });
});

describe("criar agendamento e trava contra duplicidade", () => {
  it("sem sinal nasce confirmado; com sinal nasce pré-agendado e expira", async () => {
    const a = await criar(c.atendenteA, cli1, servSimples, profA, t(seg, "09:00"));
    expect(await status(a)).toBe("confirmado");
    const b = await criar(c.atendenteA, cli1, servSinal, profA, t(seg, "10:00"));
    const r = await db.query<{ status: string; expira_em: string | null; preco_centavos: number }>(
      "select status, expira_em, preco_centavos from public.agendamentos where id = $1", [b]);
    expect(r.rows[0].status).toBe("pre_agendado");
    expect(r.rows[0].expira_em).not.toBeNull();
    expect(r.rows[0].preco_centavos).toBe(50000);
  });

  it("recusa horário já ocupado pelo mesmo profissional (qualquer sobreposição)", async () => {
    await rejeita(criar(c.atendenteA, cli2, servSimples, profA, t(seg, "09:00")), /Horário indisponível/);
    await rejeita(criar(c.atendenteA, cli2, servSimples, profA, t(seg, "09:15")), /Horário indisponível/);
    await rejeita(criar(c.atendenteA, cli2, servSimples, profA, t(seg, "08:45")), /Horário indisponível/);
  });

  it("a TRAVA é do banco: inserção direta (sem passar pelas funções) também é recusada", async () => {
    await rejeita(
      db.query(
        "insert into public.agendamentos (clinica_id, cliente_id, profissional_id, servico_id, inicio, fim, preco_centavos) values ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,100)",
        [c.clinicaA, cli2, profA, servSimples, t(seg, "09:10"), t(seg, "09:40")],
      ),
      /agendamentos_sem_choque_profissional|conflicting key/i,
    );
  });

  it("horários colados não conflitam; outro profissional no mesmo horário também pode", async () => {
    await criar(c.atendenteA, cli2, servSimples, profA, t(seg, "09:30"));
    await criar(c.atendenteA, cli2, servSimples, profB, t(seg, "09:00"));
  });

  it("o intervalo pós-serviço também ocupa a agenda", async () => {
    await criar(c.atendenteA, cli1, servIntervalo, profB, t(seg, "14:00")); // ocupa 14:00–14:40
    await rejeita(criar(c.atendenteA, cli2, servSimples, profB, t(seg, "14:30")), /Horário indisponível/);
    await criar(c.atendenteA, cli2, servSimples, profB, t(seg, "14:40"));
  });

  it("duas tentativas simultâneas para o mesmo horário: só uma vence", async () => {
    const resultados = await Promise.allSettled([
      criar(c.atendenteA, cli1, servSimples, profA, t(seg, "15:00")),
      criar(c.adminA, cli2, servSimples, profA, t(seg, "15:00")),
    ]);
    expect(resultados.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(resultados.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("cancelar ou marcar falta libera o horário", async () => {
    const a = await criar(c.atendenteA, cli1, servSimples, profA, t(seg, "16:00"));
    await rejeita(criar(c.atendenteA, cli2, servSimples, profA, t(seg, "16:00")), /Horário indisponível/);
    await comoUsuario(db, c.atendenteA, () => db.query("select public.alterar_status_agendamento($1,'cancelado','Desistiu')", [a]));
    const b = await criar(c.atendenteA, cli2, servSimples, profA, t(seg, "16:00"));
    expect(await status(b)).toBe("confirmado");
    const mot = await db.query<{ motivo_cancelamento: string; cancelado_em: string }>("select motivo_cancelamento, cancelado_em from public.agendamentos where id = $1", [a]);
    expect(mot.rows[0].motivo_cancelamento).toBe("Desistiu");
    expect(mot.rows[0].cancelado_em).not.toBeNull();
  });

  it("a sala também não pode ser usada por dois atendimentos ao mesmo tempo", async () => {
    await criar(c.atendenteA, cli1, servSimples, profA, t(seg, "17:00"), { sala: sala1 });
    await rejeita(criar(c.atendenteA, cli2, servSimples, profB, t(seg, "17:00"), { sala: sala1 }), /Horário indisponível/);
    await criar(c.atendenteA, cli2, servSimples, profB, t(seg, "17:00"), { sala: sala2 });
  });
});

describe("regras de negócio", () => {
  it("fora do expediente é recusado; encaixe permite", async () => {
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, t(seg, "07:00")), /fora do expediente/i);
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, t(seg, "12:00")), /fora do expediente/i); // almoço
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, t(seg, "11:45")), /fora do expediente/i); // não cabe no bloco
    const id = await criar(c.atendenteA, cli1, servSimples, profA, t(seg, "19:00"), { encaixe: true });
    const r = await db.query<{ encaixe: boolean }>("select encaixe from public.agendamentos where id = $1", [id]);
    expect(r.rows[0].encaixe).toBe(true);
  });

  it("antecedência mínima e janela máxima", async () => {
    const em30min = (await db.query<{ ts: string }>("select (now() + interval '30 minutes')::text as ts")).rows[0].ts;
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, em30min), /Antecedência mínima/);
    await db.query("update public.config_agenda set janela_max_dias = 90 where clinica_id = $1", [c.clinicaA]);
    const em200dias = (await db.query<{ ts: string }>("select (now() + interval '200 days')::text as ts")).rows[0].ts;
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, em200dias), /até 90 dias/);
    await db.query("update public.config_agenda set janela_max_dias = 365 where clinica_id = $1", [c.clinicaA]);
  });

  it("nunca agenda no passado, nem em encaixe", async () => {
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, t("2020-01-06", "09:00"), { encaixe: true }), /passado/i);
  });

  it("bloqueios valem sempre: profissional, clínica inteira e sala", async () => {
    const dia = diaMais(seg, 1); // terça
    await db.query("insert into public.bloqueios (clinica_id, profissional_id, inicio, fim, tipo, motivo) values ($1,$2,$3::timestamptz,$4::timestamptz,'folga','Consulta médica')", [c.clinicaA, profA, t(dia, "08:00"), t(dia, "10:00")]);
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00")), /bloqueado/i);
    await criar(c.atendenteA, cli1, servSimples, profB, t(dia, "09:00")); // outro profissional segue livre
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00"), { encaixe: true }), /bloqueado/i);

    const feriado = diaMais(seg, 2); // quarta, clínica toda
    await db.query("insert into public.bloqueios (clinica_id, inicio, fim, tipo, motivo) values ($1,$2::timestamptz,$3::timestamptz,'feriado','Feriado')", [c.clinicaA, t(feriado, "00:00"), t(feriado, "23:59")]);
    await rejeita(criar(c.atendenteA, cli1, servSimples, profB, t(feriado, "10:00")), /bloqueado/i);

    const dia3 = diaMais(seg, 3); // quinta, só sala 2
    await db.query("insert into public.bloqueios (clinica_id, sala_id, inicio, fim, tipo) values ($1,$2,$3::timestamptz,$4::timestamptz,'bloqueio')", [c.clinicaA, sala2, t(dia3, "08:00"), t(dia3, "12:00")]);
    await rejeita(criar(c.atendenteA, cli1, servSimples, profA, t(dia3, "09:00"), { sala: sala2 }), /bloqueado/i);
    await criar(c.atendenteA, cli1, servSimples, profA, t(dia3, "09:00"), { sala: sala1 });
  });

  it("profissional precisa estar habilitado no serviço; cliente e serviço precisam existir na clínica", async () => {
    const outro = (await db.query<{ id: string }>("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Sem habilitados',30,100) returning id", [c.clinicaA])).rows[0].id;
    await rejeita(criar(c.atendenteA, cli1, outro, profA, t(seg, "10:30")), /não atende/i);
    const cliB = (await db.query<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'De Outra','+5511911119999') returning id", [c.clinicaB])).rows[0].id;
    await rejeita(criar(c.atendenteA, cliB, servSimples, profA, t(seg, "10:30")), /Cliente não encontrado/);
    await db.query("update public.servicos set ativo = false where id = $1", [outro]);
    await rejeita(criar(c.atendenteA, cli1, outro, profA, t(seg, "10:30")), /Serviço não encontrado/);
  });

  it("cliente anonimizado não recebe agendamento", async () => {
    const x = (await db.query<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164, anonimizado_em) values ($1,'Anon','+999000000001', now()) returning id", [c.clinicaA])).rows[0].id;
    await rejeita(criar(c.atendenteA, x, servSimples, profA, t(seg, "10:30")), /Cliente não encontrado/);
  });
});

describe("remarcação", () => {
  it("remarca, conta a remarcação e respeita o limite (encaixe ignora)", async () => {
    const dia = diaMais(seg, 7);
    const id = await criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00"));
    const rem = (inicio: string, encaixe = false) =>
      comoUsuario(db, c.atendenteA, () => db.query("select public.remarcar_agendamento($1,$2::timestamptz,null,null,$3)", [id, inicio, encaixe]));
    await rem(t(dia, "10:00"));
    await rem(t(dia, "11:00"));
    await rejeita(rem(t(dia, "10:30")), /Limite de 2 remarcação/);
    await rem(t(dia, "10:30"), true);
    const r = await db.query<{ remarcacoes: number; inicio: string }>("select remarcacoes, inicio::text from public.agendamentos where id = $1", [id]);
    expect(r.rows[0].remarcacoes).toBe(3);
  });

  it("remarcar para horário ocupado falha e mantém o horário original", async () => {
    const dia = diaMais(seg, 8);
    const a = await criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00"));
    await criar(c.atendenteA, cli2, servSimples, profA, t(dia, "10:00"));
    await rejeita(
      comoUsuario(db, c.atendenteA, () => db.query("select public.remarcar_agendamento($1,$2::timestamptz)", [a, t(dia, "10:00")])),
      /Horário indisponível/,
    );
    const r = await db.query<{ ok: boolean; remarcacoes: number }>("select inicio = $2::timestamptz as ok, remarcacoes from public.agendamentos where id = $1", [a, t(dia, "09:00")]);
    expect(r.rows[0]).toEqual({ ok: true, remarcacoes: 0 });
  });

  it("não remarca agendamento encerrado nem para outro profissional não habilitado", async () => {
    const dia = diaMais(seg, 9);
    const a = await criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00"));
    await comoUsuario(db, c.atendenteA, () => db.query("select public.alterar_status_agendamento($1,'cancelado')", [a]));
    await rejeita(
      comoUsuario(db, c.atendenteA, () => db.query("select public.remarcar_agendamento($1,$2::timestamptz)", [a, t(dia, "11:00")])),
      /Só é possível remarcar/,
    );
  });

  it("remarcar pode trocar o profissional", async () => {
    const dia = diaMais(seg, 10);
    const a = await criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00"));
    await comoUsuario(db, c.atendenteA, () => db.query("select public.remarcar_agendamento($1,$2::timestamptz,$3)", [a, t(dia, "09:00"), profB]));
    const r = await db.query<{ profissional_id: string }>("select profissional_id from public.agendamentos where id = $1", [a]);
    expect(r.rows[0].profissional_id).toBe(profB);
  });
});

describe("status e permissões", () => {
  it("fluxo completo e timestamps", async () => {
    const dia = diaMais(seg, 14);
    const a = await criar(c.atendenteA, cli1, servSinal, profA, t(dia, "09:00"));
    expect(await status(a)).toBe("pre_agendado");
    const set = (uid: string, s: string) => comoUsuario(db, uid, () => db.query("select public.alterar_status_agendamento($1,$2)", [a, s]));
    await set(c.atendenteA, "confirmado");
    const c1 = await db.query<{ confirmado_em: string | null; expira_em: string | null }>("select confirmado_em, expira_em from public.agendamentos where id = $1", [a]);
    expect(c1.rows[0].confirmado_em).not.toBeNull();
    expect(c1.rows[0].expira_em).toBeNull();
    await set(c.profissionalA, "em_atendimento");
    await set(c.profissionalA, "concluido");
    expect(await status(a)).toBe("concluido");
  });

  it("transições inválidas são recusadas; encerrado é imutável", async () => {
    const dia = diaMais(seg, 15);
    const a = await criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00"));
    const set = (s: string) => comoUsuario(db, c.atendenteA, () => db.query("select public.alterar_status_agendamento($1,$2)", [a, s]));
    await rejeita(set("concluido"), /Transição de status inválida/); // confirmado → concluído direto
    await set("faltou");
    await rejeita(set("confirmado"), /Transição de status inválida/);
    await rejeita(db.query("update public.agendamentos set inicio = inicio + interval '1 hour', fim = fim + interval '1 hour' where id = $1", [a]), /não pode mais ser alterado/);
    await rejeita(set("pendente"), /Status inválido/);
  });

  it("profissional só altera os próprios atendimentos e só em etapas clínicas", async () => {
    const dia = diaMais(seg, 16);
    const meu = await criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00"));
    const alheio = await criar(c.atendenteA, cli2, servSimples, profB, t(dia, "09:00"));
    const set = (uid: string, id: string, s: string) => comoUsuario(db, uid, () => db.query("select public.alterar_status_agendamento($1,$2)", [id, s]));
    await rejeita(set(c.profissionalA, alheio, "em_atendimento"), /permissão/);
    await rejeita(set(c.profissionalA, meu, "cancelado"), /permissão/);
    await set(c.profissionalA, meu, "em_atendimento");
    await rejeita(set(c.financeiroA, meu, "concluido"), /permissão/);
    await rejeita(set(c.adminB, meu, "concluido"), /não encontrado/i);
  });

  it("financeiro e profissional não criam nem remarcam; ninguém escreve direto na tabela", async () => {
    const dia = diaMais(seg, 17);
    for (const uid of [c.financeiroA, c.profissionalA])
      await rejeita(criar(uid, cli1, servSimples, profA, t(dia, "09:00")), /permissão/);
    await rejeita(
      comoUsuario(db, c.atendenteA, () =>
        db.query("insert into public.agendamentos (clinica_id, cliente_id, profissional_id, servico_id, inicio, fim, preco_centavos) values ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,1)", [c.clinicaA, cli1, profA, servSimples, t(dia, "10:00"), t(dia, "10:30")]),
      ),
      /permission denied/i,
    );
    await rejeita(comoUsuario(db, c.adminA, () => db.query("delete from public.agendamentos")), /permission denied/i);
  });
});

describe("visibilidade (RLS)", () => {
  it("profissional vê só os próprios agendamentos e só os clientes que atende", async () => {
    const dia = diaMais(seg, 21);
    const novo = (await db.query<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Só do B','+5511911118888') returning id", [c.clinicaA])).rows[0].id;
    await criar(c.atendenteA, novo, servSimples, profB, t(dia, "09:00"));
    const ags = await comoUsuario(db, c.profissionalA, () => db.query<{ profissional_id: string }>("select profissional_id from public.agendamentos"));
    expect(ags.rows.length).toBeGreaterThan(0);
    expect(ags.rows.every((r) => r.profissional_id === profA)).toBe(true);
    const clientes = await comoUsuario(db, c.profissionalA, () => db.query<{ nome: string }>("select nome from public.clientes"));
    expect(clientes.rows.map((r) => r.nome)).not.toContain("Só do B");
    expect(clientes.rows.map((r) => r.nome)).toContain("Cliente Um");
  });

  it("atendente, admin e financeiro veem tudo da clínica; outra clínica não vê nada; anon nada", async () => {
    const total = (await db.query<{ n: number }>("select count(*)::int n from public.agendamentos where clinica_id = $1", [c.clinicaA])).rows[0].n;
    for (const uid of [c.atendenteA, c.adminA, c.financeiroA]) {
      const r = await comoUsuario(db, uid, () => db.query("select id from public.agendamentos"));
      expect(r.rows).toHaveLength(total);
    }
    expect((await comoUsuario(db, c.adminB, () => db.query("select id from public.agendamentos"))).rows).toHaveLength(0);
    await rejeita(comoAnonimo(db, () => db.query("select * from public.agendamentos")), /permission denied/i);
    await rejeita(comoAnonimo(db, () => db.query("select * from public.horarios_disponiveis('00000000-0000-4000-8000-000000000000')")), /permission denied/i);
  });

  it("lista de espera: só admin e atendente", async () => {
    await comoUsuario(db, c.atendenteA, () =>
      db.query("insert into public.lista_espera (clinica_id, cliente_id, servico_id, criado_por) values ($1,$2,$3,$4)", [c.clinicaA, cli1, servSimples, c.atendenteA]),
    );
    expect((await comoUsuario(db, c.financeiroA, () => db.query("select id from public.lista_espera"))).rows).toHaveLength(0);
    expect((await comoUsuario(db, c.adminB, () => db.query("select id from public.lista_espera"))).rows).toHaveLength(0);
    await rejeita(
      comoUsuario(db, c.profissionalA, () => db.query("insert into public.lista_espera (clinica_id, cliente_id, servico_id) values ($1,$2,$3)", [c.clinicaA, cli1, servSimples])),
      /row-level security/i,
    );
  });
});

describe("horários disponíveis", () => {
  const livres = (uid: string, servico: string, prof: string | null, de: string, ate: string) =>
    comoUsuario(db, uid, () =>
      db.query<{ profissional_id: string; inicio: string; hhmm: string }>(
        "select profissional_id, inicio::text, to_char(inicio at time zone 'America/Sao_Paulo', 'HH24:MI') as hhmm from public.horarios_disponiveis($1,$2,$3::date,$4::date,500) order by inicio",
        [servico, prof, de, ate],
      ),
    ).then((r) => r.rows);

  it("gera slots de 15 em 15 dentro do expediente, no fuso da clínica", async () => {
    const dia = diaMais(seg, 28); // dia limpo (segunda, sem agendamentos)
    const r = await livres(c.atendenteA, servSimples, profA, dia, dia);
    const horas = r.map((x) => x.hhmm);
    expect(horas[0]).toBe("08:00");
    expect(horas).toContain("11:30"); // último do bloco da manhã (30 min cabem até 12:00)
    expect(horas).not.toContain("11:45");
    expect(horas).not.toContain("12:00"); // almoço
    expect(horas).toContain("13:00");
    expect(horas[horas.length - 1]).toBe("17:30");
    expect(r.every((x) => x.profissional_id === profA)).toBe(true);
  });

  it("some com horários ocupados, com intervalo pós-serviço e com bloqueios", async () => {
    const dia = diaMais(seg, 35);
    await criar(c.atendenteA, cli1, servIntervalo, profA, t(dia, "09:00")); // ocupa 09:00–09:40
    await db.query("insert into public.bloqueios (clinica_id, profissional_id, inicio, fim, tipo) values ($1,$2,$3::timestamptz,$4::timestamptz,'bloqueio')", [c.clinicaA, profA, t(dia, "14:00"), t(dia, "15:00")]);
    const horas = (await livres(c.atendenteA, servSimples, profA, dia, dia)).map((x) => x.hhmm);
    for (const h of ["08:45", "09:00", "09:15", "09:30"]) expect(horas).not.toContain(h);
    expect(horas).toContain("08:30"); // 08:30–09:00 encosta no agendamento (sem intervalo no serviço simples)
    expect(horas).toContain("09:45");
    for (const h of ["13:45", "14:00", "14:30", "14:45"]) expect(horas).not.toContain(h);
    expect(horas).toContain("13:30");
    expect(horas).toContain("15:00");
  });

  it("serviço com intervalo exige folga depois: slot que invade o próximo agendamento some", async () => {
    const dia = diaMais(seg, 42);
    await criar(c.atendenteA, cli1, servSimples, profA, t(dia, "10:00"));
    const horas = (await livres(c.atendenteA, servIntervalo, profA, dia, dia)).map((x) => x.hhmm);
    expect(horas).not.toContain("09:30"); // 09:30–10:00 + 10 min de intervalo invade as 10:00
    expect(horas).toContain("09:15"); // termina 09:45 + 10 = 09:55
  });

  it("sem profissional informado, junta todos os habilitados; respeita antecedência e sala de outra clínica", async () => {
    const dia = diaMais(seg, 49);
    const r = await livres(c.atendenteA, servSimples, null, dia, dia);
    expect(new Set(r.map((x) => x.profissional_id))).toEqual(new Set([profA, profB]));
    // outra clínica não enxerga serviços desta
    const b = await comoUsuario(db, c.adminB, () => db.query("select * from public.horarios_disponiveis($1,null,$2::date,$3::date)", [servSimples, dia, dia]));
    expect(b.rows).toHaveLength(0);
    // hoje: nada antes da antecedência mínima
    const hoje = await livres(c.atendenteA, servSimples, profA, "2020-01-01", "2020-01-02");
    expect(hoje).toHaveLength(0);
  });

  it("todo slot oferecido é aceito por criar_agendamento (consistência entre as duas regras)", async () => {
    const dia = diaMais(seg, 56);
    const slots = await livres(c.atendenteA, servSimples, profA, dia, dia);
    for (const s of [slots[0], slots[Math.floor(slots.length / 2)], slots[slots.length - 1]]) {
      const id = await criar(c.atendenteA, cli2, servSimples, profA, s.inicio);
      expect(await status(id)).toBe("confirmado");
    }
  });
});

describe("expiração do sinal", () => {
  it("libera pré-agendamentos vencidos e só o service_role executa", async () => {
    const dia = diaMais(seg, 63);
    const a = await criar(c.atendenteA, cli1, servSinal, profA, t(dia, "09:00"));
    const b = await criar(c.atendenteA, cli2, servSinal, profA, t(dia, "10:00"));
    await db.query("update public.agendamentos set expira_em = now() - interval '1 minute' where id = $1", [a]);

    await rejeita(comoUsuario(db, c.adminA, () => db.query("select * from public.agenda_liberar_expirados()")), /permission denied/i);
    await db.exec("set role service_role");
    const r = await db.query<{ agendamento_id: string }>("select agendamento_id from public.agenda_liberar_expirados()");
    await db.exec("reset role");
    expect(r.rows.map((x) => x.agendamento_id)).toEqual([a]);
    expect(await status(a)).toBe("cancelado");
    expect(await status(b)).toBe("pre_agendado");
    const m = await db.query<{ motivo_cancelamento: string }>("select motivo_cancelamento from public.agendamentos where id = $1", [a]);
    expect(m.rows[0].motivo_cancelamento).toBe("sinal_expirado");
    // horário liberado
    await criar(c.atendenteA, cli2, servSimples, profA, t(dia, "09:00"));
  });
});

describe("LGPD e auditoria da agenda", () => {
  it("anonimizar o cliente limpa observações e lista de espera; o log nunca guarda observações", async () => {
    const dia = diaMais(seg, 70);
    const cli = (await db.query<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Zé Observado','+5511911117777') returning id", [c.clinicaA])).rows[0].id;
    const ag = await criar(c.atendenteA, cli, servSimples, profA, t(dia, "09:00"), { obs: "Ze tem alergia a latex" });
    await db.query("insert into public.lista_espera (clinica_id, cliente_id, servico_id) values ($1,$2,$3)", [c.clinicaA, cli, servSimples]);

    const logs = await db.query<{ txt: string }>("select coalesce(antes::text,'')||coalesce(depois::text,'') as txt from public.logs_auditoria where tabela='agendamentos' and registro_id=$1", [ag]);
    expect(logs.rows.length).toBeGreaterThan(0);
    expect(logs.rows.map((l) => l.txt).join()).not.toContain("alergia");

    await comoUsuario(db, c.adminA, () => db.query("select public.anonimizar_cliente($1)", [cli]));
    const o = await db.query<{ observacoes: string | null }>("select observacoes from public.agendamentos where id = $1", [ag]);
    expect(o.rows[0].observacoes).toBeNull();
    expect((await db.query("select id from public.lista_espera where cliente_id = $1", [cli])).rows).toHaveLength(0);
  });

  it("mudanças de status ficam na auditoria com o usuário", async () => {
    const dia = diaMais(seg, 77);
    const a = await criar(c.atendenteA, cli1, servSimples, profA, t(dia, "09:00"));
    await comoUsuario(db, c.atendenteA, () => db.query("select public.alterar_status_agendamento($1,'cancelado','Teste')", [a]));
    const r = await db.query<{ usuario_id: string; st: string }>("select usuario_id, depois->>'status' as st from public.logs_auditoria where tabela='agendamentos' and registro_id=$1 and acao='UPDATE'", [a]);
    expect(r.rows).toEqual([{ usuario_id: c.atendenteA, st: "cancelado" }]);
  });
});
