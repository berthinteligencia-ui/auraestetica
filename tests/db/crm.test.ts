import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
let prof: string;
let serv: string;
let n = 0;

const TZ = "America/Sao_Paulo";
const q = async <T extends object>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const um = async <T extends object>(sql: string, p: unknown[] = []) => (await q<T>(sql, p))[0];

const novoCliente = async (extra: { status?: string; nasc?: string | null; optOut?: boolean; marketing?: boolean | null } = {}) => {
  n += 1;
  const id = (await um<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164, status, data_nascimento, marketing_opt_out) values ($1,$2,$3,$4,$5,$6) returning id", [
    c.clinicaA, `Cliente ${n}`, `+551191111${String(n).padStart(4, "0")}`, extra.status ?? "ativo", extra.nasc ?? null, extra.optOut ?? false,
  ])).id;
  if (extra.marketing !== undefined && extra.marketing !== null)
    await db.query("insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal) values ($1,$2,'marketing',$3,'v1','painel')", [c.clinicaA, id, extra.marketing]);
  return id;
};
const etapaDe = async (cli: string) => (await um<{ slug: string }>("select e.slug from public.clientes c join public.etapas_funil e on e.id = c.etapa_funil_id where c.id = $1", [cli]))?.slug ?? null;
const definirEtapa = (cli: string, slug: string | null) =>
  db.query("update public.clientes set etapa_funil_id = (select id from public.etapas_funil where clinica_id = $2 and slug = $3) where id = $1", [cli, c.clinicaA, slug]);
const em = async (dias: number, hhmm: string) => (await um<{ t: string }>("select (((current_date + $1::int) + $2::time) at time zone $3)::text as t", [dias, hhmm, TZ])).t;
const agendar = async (cli: string, inicio: string, status: string | null = "pre_agendado") =>
  (await um<{ id: string }>("select public.agenda_criar($1,$2,$3,$4,$5::timestamptz,null,'painel',true,null,$6,null) as id", [c.clinicaA, cli, serv, prof, inicio, status])).id;
const concluir = async (ag: string) => {
  const s = (await um<{ status: string }>("select status from public.agendamentos where id=$1", [ag])).status;
  if (s === "pre_agendado") await db.query("select public.agenda_status($1,$2,'confirmado',null)", [c.clinicaA, ag]);
  await db.query("select public.agenda_status($1,$2,'em_atendimento',null)", [c.clinicaA, ag]);
  await db.query("select public.agenda_status($1,$2,'concluido',null)", [c.clinicaA, ag]);
};
/** Dá uma visita concluída há `dias` dias (retroage as datas direto na tabela: concluído é imutável pelas funções). */
const visitaHa = async (cli: string, dias: number) => {
  const ag = await agendar(cli, await em(20 + n, "10:00"));
  await concluir(ag);
  await db.query("alter table public.agendamentos disable trigger user", []);
  await db.query("update public.agendamentos set inicio = now() - make_interval(days => $2, mins => $3), fim = now() - make_interval(days => $2, mins => $3) + interval '20 minutes', fim_ocupado = now() - make_interval(days => $2, mins => $3) + interval '20 minutes' where id = $1", [ag, dias, n * 30]);
  await db.query("alter table public.agendamentos enable trigger user", []);
  return ag;
};

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  await db.query("update public.config_agenda set janela_max_dias = 365 where clinica_id = $1", [c.clinicaA]);
  prof = (await um<{ id: string }>("insert into public.profissionais (clinica_id, nome) values ($1,'Dra. A') returning id", [c.clinicaA])).id;
  serv = (await um<{ id: string }>("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Consulta',30,10000) returning id", [c.clinicaA])).id;
  await db.query("insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)", [c.clinicaA, serv, prof]);
  await db.query("insert into public.whatsapp_config (clinica_id, status) values ($1,'conectado')", [c.clinicaA]);
});
afterAll(() => db.close());

beforeEach(async () => {
  await db.query("alter table public.agendamentos disable trigger user");
  await db.query("delete from public.agendamentos");
  await db.query("alter table public.agendamentos enable trigger user");
  await db.query("delete from public.campanhas");
  await db.query("update public.config_lembretes set silencioso_inicio = '21:00', silencioso_fim = '21:00', limite_campanha_diario = 50 where clinica_id = $1", [c.clinicaA]);
});

describe("funil automático", () => {
  it("agendar -> agendado; concluir -> compareceu; segunda visita -> recorrente (nunca rebaixa)", async () => {
    const cli = await novoCliente({ status: "lead" });
    await definirEtapa(cli, "novo");
    const a1 = await agendar(cli, await em(5, "10:00"));
    expect(await etapaDe(cli)).toBe("agendado");
    await concluir(a1);
    expect(await etapaDe(cli)).toBe("compareceu");
    expect((await um<{ status: string }>("select status from public.clientes where id=$1", [cli])).status).toBe("ativo");
    const a2 = await agendar(cli, await em(6, "10:00"));
    expect(await etapaDe(cli)).toBe("compareceu"); // novo agendamento não rebaixa
    await concluir(a2);
    expect(await etapaDe(cli)).toBe("recorrente");
    await agendar(cli, await em(7, "10:00"));
    expect(await etapaDe(cli)).toBe("recorrente");
  });

  it("cliente 'perdido' que volta a agendar vai para 'agendado'; sem etapa também entra no funil", async () => {
    const perdido = await novoCliente();
    await definirEtapa(perdido, "perdido");
    await agendar(perdido, await em(5, "10:00"));
    expect(await etapaDe(perdido)).toBe("agendado");
    const semEtapa = await novoCliente();
    await definirEtapa(semEtapa, null);
    await agendar(semEtapa, await em(5, "11:00"));
    expect(await etapaDe(semEtapa)).toBe("agendado");
  });
});

describe("público da campanha", () => {
  const publico = (seg: object) => q<{ cliente_id: string; motivo: string | null }>("select * from public.campanha_publico($1, $2::jsonb)", [c.clinicaA, JSON.stringify(seg)]);

  it("separa elegíveis, opt-out e sem consentimento de marketing", async () => {
    const ok = await novoCliente({ marketing: true });
    const sem = await novoCliente();
    const revogou = await novoCliente({ marketing: true });
    await db.query("insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal) values ($1,$2,'marketing',false,'v2','painel')", [c.clinicaA, revogou]);
    const opt = await novoCliente({ marketing: true, optOut: true });
    const por = new Map((await publico({})).map((r) => [r.cliente_id, r.motivo]));
    expect(por.get(ok)).toBeNull();
    expect(por.get(sem)).toBe("sem_consentimento_marketing");
    expect(por.get(revogou)).toBe("sem_consentimento_marketing"); // vale o ÚLTIMO registro
    expect(por.get(opt)).toBe("opt_out");
  });

  it("nunca inclui outra clínica nem anonimizados", async () => {
    const outra = (await um<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Outra','+551100000001') returning id", [c.clinicaB])).id;
    const anon = await novoCliente({ marketing: true });
    await db.query("update public.clientes set anonimizado_em = now() where id = $1", [anon]);
    const ids = (await publico({})).map((r) => r.cliente_id);
    expect(ids).not.toContain(outra);
    expect(ids).not.toContain(anon);
  });

  it("filtra por status e por tag", async () => {
    const lead = await novoCliente({ status: "lead", marketing: true });
    const ativo = await novoCliente({ status: "ativo", marketing: true });
    expect((await publico({ status: "lead" })).map((r) => r.cliente_id)).toContain(lead);
    expect((await publico({ status: "lead" })).map((r) => r.cliente_id)).not.toContain(ativo);
    const tag = (await um<{ id: string }>("insert into public.tags (clinica_id, nome) values ($1,'Campanha VIP') returning id", [c.clinicaA])).id;
    await db.query("insert into public.cliente_tags (clinica_id, cliente_id, tag_id) values ($1,$2,$3)", [c.clinicaA, ativo, tag]);
    expect((await publico({ tag_ids: [tag] })).map((r) => r.cliente_id)).toEqual([ativo]);
  });

  it("retorno/reativação: última visita antiga e sem consulta futura", async () => {
    const antigo = await novoCliente({ marketing: true });
    await visitaHa(antigo, 100);
    const recente = await novoCliente({ marketing: true });
    await visitaHa(recente, 10);
    const comFutura = await novoCliente({ marketing: true });
    await visitaHa(comFutura, 100);
    await agendar(comFutura, await em(9, "10:00"));
    const nunca = await novoCliente({ marketing: true });
    const ids = (await publico({ dias_sem_visita: 60 })).map((r) => r.cliente_id);
    expect(ids).toContain(antigo);
    expect(ids).not.toContain(recente);
    expect(ids).not.toContain(comFutura);
    expect(ids).not.toContain(nunca); // quem nunca veio não é "retorno"
  });

  it("aniversário de hoje e do mês (no fuso da clínica)", async () => {
    const hoje = (await um<{ d: string }>("select make_date(1990, extract(month from (now() at time zone $1))::int, extract(day from (now() at time zone $1))::int)::text as d", [TZ])).d;
    const mesmoMes = (await um<{ d: string }>("select make_date(1985, extract(month from (now() at time zone $1))::int, 1)::text as d", [TZ])).d;
    const hojeCli = await novoCliente({ nasc: hoje, marketing: true });
    const mesCli = await novoCliente({ nasc: mesmoMes, marketing: true });
    const outro = await novoCliente({ nasc: "1990-01-01", marketing: true });
    const semData = await novoCliente({ marketing: true });
    const h = (await publico({ aniversario: "hoje" })).map((r) => r.cliente_id);
    expect(h).toContain(hojeCli);
    expect(h).not.toContain(semData);
    const m = (await publico({ aniversario: "mes" })).map((r) => r.cliente_id);
    expect(m).toEqual(expect.arrayContaining([hojeCli, mesCli]));
    if (!hoje.startsWith("1990-01")) expect(m).not.toContain(outro);
  });
});

describe("campanhas: iniciar, enviar e controles", () => {
  // isola cada teste: clientes de testes anteriores não podem ser elegíveis
  beforeEach(async () => {
    await db.query("update public.clientes set marketing_opt_out = true where clinica_id = $1", [c.clinicaA]);
  });
  const criar = async (seg: object = {}, agendada: string | null = null) =>
    (await um<{ id: string }>("insert into public.campanhas (clinica_id, nome, tipo, mensagem, segmento, agendada_para) values ($1,'Teste','avulsa','Olá {nome_cliente}',$2::jsonb,$3) returning id", [c.clinicaA, JSON.stringify(seg), agendada])).id;
  const iniciar = (uid: string, id: string) => comoUsuario(db, uid, () => db.query<{ n: number }>("select public.iniciar_campanha($1) as n", [id]));
  const destinos = async (id: string) => q<{ status: string; erro: string | null }>("select status, erro from public.campanha_destinatarios where campanha_id=$1 order by id", [id]);

  it("só admin inicia; exige WhatsApp, rascunho e ao menos um elegível; só elegíveis viram destinatários", async () => {
    const camp = await criar();
    await expect(iniciar(c.atendenteA, camp)).rejects.toThrow(/permiss/i);
    await expect(iniciar(c.adminA, camp)).rejects.toThrow(/eleg/i); // ninguém elegível ainda
    const bom = await novoCliente({ marketing: true });
    await novoCliente(); // sem consentimento
    await novoCliente({ marketing: true, optOut: true });
    expect((await iniciar(c.adminA, camp)).rows[0].n).toBe(1);
    expect((await q<{ cliente_id: string }>("select cliente_id from public.campanha_destinatarios where campanha_id=$1", [camp])).map((r) => r.cliente_id)).toContain(bom);
    await expect(iniciar(c.adminA, camp)).rejects.toThrow(/rascunho/i);
  });

  it("sem WhatsApp configurado não inicia", async () => {
    await novoCliente({ marketing: true });
    const camp = await criar();
    const salvo = await q("select * from public.whatsapp_config where clinica_id=$1", [c.clinicaA]);
    await db.query("delete from public.whatsapp_config where clinica_id=$1", [c.clinicaA]);
    await expect(iniciar(c.adminA, camp)).rejects.toThrow(/WhatsApp/);
    expect(salvo.length).toBe(1);
    await db.query("insert into public.whatsapp_config (clinica_id, status) values ($1,'conectado')", [c.clinicaA]);
  });

  it("reserva respeitando o limite diário e nunca repete (at-most-once)", async () => {
    for (let i = 0; i < 3; i++) await novoCliente({ marketing: true });
    const camp = await criar({ status: "ativo" });
    await db.query("delete from public.campanha_destinatarios");
    await iniciar(c.adminA, camp);
    await db.query("update public.config_lembretes set limite_campanha_diario = 2 where clinica_id = $1", [c.clinicaA]);
    const r1 = await q<{ destinatario_id: string; mensagem: string }>("select * from public.campanhas_reservar(10)");
    expect(r1.length).toBe(2);
    expect(r1[0].mensagem).toContain("{nome_cliente}");
    for (const r of r1) await db.query("select public.campanhas_marcar($1, true, null, 'm')", [r.destinatario_id]);
    expect((await q("select * from public.campanhas_reservar(10)")).length).toBe(0); // teto de 2 em 24h
    await db.query("update public.config_lembretes set limite_campanha_diario = 50 where clinica_id = $1", [c.clinicaA]);
    expect((await q("select * from public.campanhas_reservar(10)")).length).toBeGreaterThanOrEqual(1);
  });

  it("não envia no horário silencioso nem antes de agendada_para; trava vira falha sem reenviar", async () => {
    await novoCliente({ marketing: true });
    const camp = await criar({}, null);
    await db.query("delete from public.campanha_destinatarios");
    await iniciar(c.adminA, camp);
    await db.query("update public.config_lembretes set silencioso_inicio = '00:00', silencioso_fim = '23:59' where clinica_id = $1", [c.clinicaA]);
    expect((await q("select * from public.campanhas_reservar(10)")).length).toBe(0);
    await db.query("update public.config_lembretes set silencioso_inicio = '21:00', silencioso_fim = '21:00' where clinica_id = $1", [c.clinicaA]);
    await db.query("update public.campanhas set agendada_para = now() + interval '1 hour' where id = $1", [camp]);
    expect((await q("select * from public.campanhas_reservar(10)")).length).toBe(0);
    await db.query("update public.campanhas set agendada_para = null where id = $1", [camp]);
    expect((await q("select * from public.campanhas_reservar(10)")).length).toBeGreaterThan(0);
    await db.query("update public.campanha_destinatarios set reservado_em = now() - interval '11 minutes' where campanha_id = $1", [camp]);
    await q("select * from public.campanhas_reservar(10)");
    expect((await destinos(camp)).every((d) => d.status === "falhou" && d.erro === "interrompido")).toBe(true);
  });

  it("quem perdeu o consentimento ou pediu opt-out depois de iniciar NÃO recebe", async () => {
    const a = await novoCliente({ marketing: true });
    const b = await novoCliente({ marketing: true });
    const camp = await criar({ status: "ativo" });
    await db.query("delete from public.campanha_destinatarios");
    await iniciar(c.adminA, camp);
    await db.query("insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal) values ($1,$2,'marketing',false,'v2','painel')", [c.clinicaA, a]);
    await db.query("update public.clientes set marketing_opt_out = true where id = $1", [b]);
    const rs = await q<{ nome_cliente: string }>("select * from public.campanhas_reservar(50)");
    expect(rs.map((r) => r.nome_cliente)).not.toEqual(expect.arrayContaining(["Cliente " + (n - 1)]));
    const ign = (await destinos(camp)).filter((d) => d.status === "ignorado").map((d) => d.erro).sort();
    expect(ign).toEqual(expect.arrayContaining(["opt_out", "sem_consentimento_marketing"]));
  });

  it("conclui quando não resta ninguém; cancelar ignora os pendentes", async () => {
    await novoCliente({ marketing: true });
    const camp = await criar({ status: "ativo" });
    await db.query("delete from public.campanha_destinatarios");
    await iniciar(c.adminA, camp);
    const r = await q<{ destinatario_id: string }>("select * from public.campanhas_reservar(50)");
    for (const x of r) await db.query("select public.campanhas_marcar($1, true, null, null)", [x.destinatario_id]);
    await q("select * from public.campanhas_reservar(50)");
    expect((await um<{ status: string }>("select status from public.campanhas where id=$1", [camp])).status).toBe("concluida");

    await novoCliente({ marketing: true });
    const outra = await criar({});
    await iniciar(c.adminA, outra);
    await comoUsuario(db, c.adminA, () => db.query("select public.cancelar_campanha($1)", [outra]));
    expect((await destinos(outra)).every((d) => d.status === "ignorado")).toBe(true);
    await expect(comoUsuario(db, c.atendenteA, () => db.query("select public.cancelar_campanha($1)", [outra]))).rejects.toThrow(/permiss/i);
  });
});

describe("opt-out por 'SAIR'", () => {
  it("ativa opt-out, grava a revogação (append-only) e cancela envios pendentes", async () => {
    const cli = await novoCliente({ marketing: true });
    const camp = (await um<{ id: string }>("insert into public.campanhas (clinica_id, nome, tipo, mensagem, segmento) values ($1,'T','avulsa','Oi','{}') returning id", [c.clinicaA])).id;
    await db.query("insert into public.campanha_destinatarios (clinica_id, campanha_id, cliente_id) values ($1,$2,$3)", [c.clinicaA, camp, cli]);
    const tel = (await um<{ t: string }>("select telefone_e164 t from public.clientes where id=$1", [cli])).t;
    expect((await um<{ n: number }>("select public.registrar_optout_marketing($1, $2::text[]) as n", [c.clinicaA, [tel, "+5500000000000"]])).n).toBe(1);
    expect((await um<{ o: boolean }>("select marketing_opt_out o from public.clientes where id=$1", [cli])).o).toBe(true);
    const ultimo = await um<{ concedido: boolean; canal: string }>("select concedido, canal from public.consentimentos where cliente_id=$1 and tipo='marketing' order by created_at desc, id desc limit 1", [cli]);
    expect(ultimo).toEqual({ concedido: false, canal: "whatsapp" });
    expect((await um<{ status: string }>("select status from public.campanha_destinatarios where cliente_id=$1", [cli])).status).toBe("ignorado");
    // idempotente
    expect((await um<{ n: number }>("select public.registrar_optout_marketing($1, $2::text[]) as n", [c.clinicaA, [tel]])).n).toBe(0);
  });
});

describe("acesso", () => {
  it("atendente lê campanhas mas não cria; admin só cria rascunho e não altera o status à força", async () => {
    const ins = (uid: string, status = "rascunho") =>
      comoUsuario(db, uid, () => db.query("insert into public.campanhas (clinica_id, nome, tipo, mensagem, status) values ($1,'X','avulsa','Oi',$2) returning id", [c.clinicaA, status]));
    await expect(ins(c.atendenteA)).rejects.toThrow(/row-level security/i);
    await expect(ins(c.adminA, "enviando")).rejects.toThrow(/row-level security/i);
    const id = (await ins(c.adminA)).rows[0] as { id: string };
    expect((await comoUsuario(db, c.atendenteA, () => db.query("select id from public.campanhas"))).rows.length).toBeGreaterThan(0);
    expect((await comoUsuario(db, c.profissionalA, () => db.query("select id from public.campanhas"))).rows.length).toBe(0);
    expect((await comoUsuario(db, c.adminB, () => db.query("select id from public.campanhas"))).rows.length).toBe(0);
    const up = await comoUsuario(db, c.adminA, () => db.query("update public.campanhas set status='enviando' where id=$1", [id.id]).catch((e) => e));
    expect(up instanceof Error || (up as { affectedRows?: number }).affectedRows === 0).toBe(true);
  });

  it("funções internas só para service_role; anon nada", async () => {
    await expect(comoUsuario(db, c.adminA, () => db.query("select * from public.campanhas_reservar(1)"))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => db.query("select public.registrar_optout_marketing($1, '{}')", [c.clinicaA]))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => db.query("select * from public.campanha_publico($1,'{}')", [c.clinicaA]))).rejects.toThrow(/permission denied/i);
    await expect(comoAnonimo(db, () => db.query("select * from public.previa_campanha('{}')"))).rejects.toThrow(/permission denied/i);
  });

  it("prévia só com contagens e só de admin/atendente", async () => {
    await novoCliente({ marketing: true });
    const r = await comoUsuario(db, c.atendenteA, () => db.query<{ total: number; elegiveis: number }>("select total::int, elegiveis::int from public.previa_campanha('{}')"));
    expect(r.rows[0].total).toBeGreaterThan(0);
    await expect(comoUsuario(db, c.financeiroA, () => db.query("select * from public.previa_campanha('{}')"))).rejects.toThrow(/permiss/i);
  });
});

describe("relatórios do CRM (RLS do chamador)", () => {
  it("funil conta clientes por etapa e é isolado por clínica", async () => {
    const x = await novoCliente();
    await definirEtapa(x, "em_conversa");
    const rel = (uid: string) => comoUsuario(db, uid, () => db.query<{ slug: string; total: number }>("select slug, total::int from public.relatorio_funil()"));
    const a = new Map((await rel(c.adminA)).rows.map((r) => [r.slug, r.total]));
    expect(a.get("em_conversa")).toBeGreaterThanOrEqual(1);
    expect([...a.keys()]).toEqual(expect.arrayContaining(["novo", "perdido"]));
    const b = new Map((await rel(c.adminB)).rows.map((r) => [r.slug, r.total]));
    expect([...b.values()].reduce((s, v) => s + v, 0)).toBe(0);
  });

  it("origem agrupa e usa 'Não informada'", async () => {
    await db.query("update public.clientes set origem = 'Instagram' where id = $1", [await novoCliente()]);
    const r = await comoUsuario(db, c.adminA, () => db.query<{ origem: string; total: number }>("select origem, total::int from public.relatorio_origem(current_date - 1, current_date + 1)"));
    const m = new Map(r.rows.map((x) => [x.origem, x.total]));
    expect(m.get("Instagram")).toBeGreaterThanOrEqual(1);
    expect(m.has("Não informada")).toBe(true);
  });
});
