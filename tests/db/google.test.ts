import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
let prof: string;
let prof2: string;
let serv: string;
let n = 0;

const TZ = "America/Sao_Paulo";
const q = async <T extends object>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const um = async <T extends object>(sql: string, p: unknown[] = []) => (await q<T>(sql, p))[0];
const em = async (dias: number, hhmm: string) => (await um<{ t: string }>("select (((current_date + $1::int) + $2::time) at time zone $3)::text as t", [dias, hhmm, TZ])).t;

const novoCliente = async (nome = "Maria da Silva", tel?: string, email?: string) => {
  n += 1;
  return (await um<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164, email) values ($1,$2,$3,$4) returning id", [
    c.clinicaA, nome, tel ?? `+551192222${String(n).padStart(4, "0")}`, email ?? null,
  ])).id;
};
const agendar = async (cli: string, inicio: string, p = prof) =>
  (await um<{ id: string }>("select public.agenda_criar($1,$2,$3,$4,$5::timestamptz,null,'painel',true,null,'confirmado',null) as id", [c.clinicaA, cli, serv, p, inicio])).id;
const outbox = (ag: string) => um<{ status: string; tentativas: number; remover_de: string | null }>("select status, tentativas, remover_de from public.google_outbox where agendamento_id=$1", [ag]);
const reservar = (lim = 20) => q<{ agendamento_id: string }>("select * from public.google_outbox_reservar($1)", [lim]);

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  await db.query("update public.config_agenda set janela_max_dias = 365 where clinica_id = $1", [c.clinicaA]);
  prof = (await um<{ id: string }>("insert into public.profissionais (clinica_id, nome) values ($1,'Dra. A') returning id", [c.clinicaA])).id;
  prof2 = (await um<{ id: string }>("insert into public.profissionais (clinica_id, nome) values ($1,'Dr. B') returning id", [c.clinicaA])).id;
  serv = (await um<{ id: string }>("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Consulta',30,10000) returning id", [c.clinicaA])).id;
  for (const p of [prof, prof2]) await db.query("insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)", [c.clinicaA, serv, p]);
});
afterAll(() => db.close());

beforeEach(async () => {
  await db.query("alter table public.agendamentos disable trigger user");
  await db.query("delete from public.agendamentos");
  await db.query("alter table public.agendamentos enable trigger user");
  await db.query("delete from public.google_calendarios");
  await db.query("delete from public.google_pendencias");
  await db.query("delete from public.bloqueios");
  await db.query("delete from public.google_config");
  await db.query("insert into public.google_config (clinica_id, refresh_token_cifrado, email_google) values ($1,'v1:x','x@exemplo.com')", [c.clinicaA]);
});

const mapear = (p: string, cal: string) =>
  db.query("insert into public.google_calendarios (clinica_id, profissional_id, calendario_id) values ($1,$2,$3)", [c.clinicaA, p, cal]);

describe("fila de saída (outbox)", () => {
  it("só enfileira agendamentos de profissional com agenda Google", async () => {
    await mapear(prof, "cal-a@group.calendar.google.com");
    const cli = await novoCliente();
    const a = await agendar(cli, await em(3, "10:00"), prof);
    const b = await agendar(cli, await em(3, "11:00"), prof2);
    expect((await outbox(a))?.status).toBe("pendente");
    expect(await outbox(b)).toBeUndefined();
  });

  it("gravar google_event_id/etag NÃO realimenta a fila (sem laço)", async () => {
    await mapear(prof, "cal-a");
    const a = await agendar(await novoCliente(), await em(3, "10:00"));
    await reservar();
    await db.query("select public.google_outbox_concluir($1, true)", [a]);
    expect(await outbox(a)).toBeUndefined();
    await db.query("select public.google_vincular_evento($1,'abc123','\"etag1\"')", [a]);
    expect(await outbox(a)).toBeUndefined();
    const r = await um<{ google_event_id: string; google_etag: string }>("select google_event_id, google_etag from public.agendamentos where id=$1", [a]);
    expect(r).toEqual({ google_event_id: "abc123", google_etag: '"etag1"' });
  });

  it("reserva só com Google conectado; concluir ok remove; mudança durante o envio mantém na fila", async () => {
    await mapear(prof, "cal-a");
    const a = await agendar(await novoCliente(), await em(3, "10:00"));
    await db.query("update public.google_config set status = 'erro_autorizacao'");
    expect(await reservar()).toHaveLength(0);
    await db.query("update public.google_config set status = 'conectado'");
    expect((await reservar()).map((r) => r.agendamento_id)).toEqual([a]);
    expect((await outbox(a))?.status).toBe("enviando");
    expect(await reservar()).toHaveLength(0); // nunca reserva duas vezes

    // remarca enquanto está "enviando": o item volta a pendente e o concluir(ok) NÃO apaga
    await db.query("select public.agenda_remarcar($1,$2,$3::timestamptz,null,null,true)", [c.clinicaA, a, await em(4, "10:00")]);
    expect((await outbox(a))?.status).toBe("pendente");
    await db.query("select public.google_outbox_concluir($1, true)", [a]);
    expect((await outbox(a))?.status).toBe("pendente");
  });

  it("falha: recuo exponencial e vira 'falhou' na 5ª tentativa; travado em 'enviando' volta à fila", async () => {
    await mapear(prof, "cal-a");
    const a = await agendar(await novoCliente(), await em(3, "10:00"));
    for (let i = 1; i <= 5; i++) {
      await db.query("update public.google_outbox set proxima_em = now() where agendamento_id = $1", [a]);
      expect(await reservar()).toHaveLength(1);
      await db.query("select public.google_outbox_concluir($1, false, 'erro 503')", [a]);
      const o = await outbox(a);
      expect(o?.tentativas).toBe(i);
      expect(o?.status).toBe(i < 5 ? "pendente" : "falhou");
    }
    const prox = await um<{ ok: boolean }>("select proxima_em > now() as ok from public.google_outbox where agendamento_id=$1", [a]);
    expect(prox.ok).toBe(true);
    expect(await reservar()).toHaveLength(0);

    const b = await agendar(await novoCliente(), await em(3, "12:00"));
    expect((await reservar()).map((r) => r.agendamento_id)).toContain(b);
    await db.query("update public.google_outbox set reservado_em = now() - interval '11 minutes' where agendamento_id=$1", [b]);
    expect((await reservar()).map((r) => r.agendamento_id)).toContain(b);
  });

  it("trocar de profissional guarda a agenda antiga para remover o evento de lá", async () => {
    await mapear(prof, "cal-a");
    await mapear(prof2, "cal-b");
    const a = await agendar(await novoCliente(), await em(3, "10:00"), prof);
    await db.query("select public.agenda_remarcar($1,$2,$3::timestamptz,$4,null,true)", [c.clinicaA, a, await em(3, "10:00"), prof2]);
    expect((await outbox(a))?.remover_de).toBe("cal-a");
  });

  it("enfileirar_futuros inclui os já existentes e ignora cancelados", async () => {
    const x = await agendar(await novoCliente(), await em(3, "10:00"));
    const y = await agendar(await novoCliente(), await em(3, "11:00"));
    await db.query("select public.agenda_status($1,$2,'cancelado','teste')", [c.clinicaA, y]);
    expect(await outbox(x)).toBeUndefined();
    await mapear(prof, "cal-a");
    await db.query("select public.google_enfileirar_futuros($1,$2)", [c.clinicaA, prof]);
    expect((await outbox(x))?.status).toBe("pendente");
    expect(await outbox(y)).toBeUndefined();
  });

  it("dados do evento: só primeiro nome, sem telefone/e-mail", async () => {
    await mapear(prof, "cal-a");
    const a = await agendar(await novoCliente("Maria da Silva", "+5511977770000", "maria@exemplo.com"), await em(3, "10:00"));
    const d = await um<Record<string, unknown>>("select * from public.google_dados_agendamento($1)", [a]);
    expect(d).toMatchObject({ servico: "Consulta", cliente_primeiro_nome: "Maria", profissional: "Dra. A", fuso: TZ, calendario_id: "cal-a" });
    expect(JSON.stringify(d)).not.toMatch(/977770000|maria@exemplo|Silva/);
  });
});

describe("entrada (Google -> sistema)", () => {
  it("bloqueio por evento é idempotente, atualiza o horário e impede agendar no período", async () => {
    const ini = await em(5, "10:00");
    const fim = await em(5, "11:00");
    const id1 = (await um<{ i: string }>("select public.google_bloqueio_upsert($1,$2,'ev1',$3::timestamptz,$4::timestamptz,'Google: Reunião') as i", [c.clinicaA, prof, ini, fim])).i;
    const id2 = (await um<{ i: string }>("select public.google_bloqueio_upsert($1,$2,'ev1',$3::timestamptz,$4::timestamptz,'Google: Reunião') as i", [c.clinicaA, prof, ini, await em(5, "11:30")])).i;
    expect(id2).toBe(id1);
    expect((await q("select 1 from public.bloqueios where google_event_id='ev1'")).length).toBe(1);
    await expect(agendar(await novoCliente(), await em(5, "11:00"))).rejects.toThrow(/indispon|bloque|fora|horário/i);
    expect((await um<{ n: number }>("select public.google_bloqueio_remover($1,'ev1') as n", [c.clinicaA])).n).toBe(1);
    expect((await um<{ n: number }>("select public.google_bloqueio_remover($1,'ev1') as n", [c.clinicaA])).n).toBe(0);
    await expect(db.query("select public.google_bloqueio_upsert($1,$2,'ev2',$3::timestamptz,$3::timestamptz,'x')", [c.clinicaA, prof, ini])).rejects.toThrow(/Intervalo/);
  });

  it("pendência aberta é única por evento+tipo e atualizada; resolver só admin/atendente", async () => {
    const ini = await em(5, "10:00");
    const fim = await em(5, "11:00");
    const reg = async (resumo: string) => (await um<{ i: string }>("select public.google_pendencia_registrar($1,$2,'ev9','sem_cliente',$3,$4::timestamptz,$5::timestamptz) as i", [c.clinicaA, prof, resumo, ini, fim])).i;
    const p1 = await reg("Reunião");
    const p2 = await reg("Reunião (editada)");
    expect(p2).toBe(p1);
    expect((await um<{ resumo: string }>("select resumo from public.google_pendencias where id=$1", [p1])).resumo).toBe("Reunião (editada)");

    await expect(comoUsuario(db, c.profissionalA, () => db.query("select public.resolver_pendencia_google($1)", [p1]))).rejects.toThrow(/permiss/i);
    expect((await comoUsuario(db, c.profissionalA, () => db.query("select id from public.google_pendencias"))).rows).toHaveLength(0);
    expect((await comoUsuario(db, c.atendenteA, () => db.query("select id from public.google_pendencias"))).rows).toHaveLength(1);
    await comoUsuario(db, c.atendenteA, () => db.query("select public.resolver_pendencia_google($1)", [p1]));
    await expect(comoUsuario(db, c.atendenteA, () => db.query("select public.resolver_pendencia_google($1)", [p1]))).rejects.toThrow(/não encontrada/i);
    // resolvida: um novo evento igual abre nova pendência
    expect(await reg("Reunião")).not.toBe(p1);
  });

  it("acha cliente só quando é exatamente um (telefone ou e-mail); ignora anonimizados e outras clínicas", async () => {
    const a = await novoCliente("Ana", "+5511955550001", "ana@exemplo.com");
    await novoCliente("Bia", "+5511955550002", "bia@exemplo.com");
    const achar = async (tels: string[], emails: string[]) => (await um<{ i: string | null }>("select public.google_achar_cliente($1,$2::text[],$3::text[]) as i", [c.clinicaA, tels, emails])).i;
    expect(await achar(["+5511955550001"], [])).toBe(a);
    expect(await achar([], ["ana@exemplo.com"])).toBe(a);
    expect(await achar(["+5511955550001"], ["ana@exemplo.com"])).toBe(a); // mesmo cliente nos dois
    expect(await achar(["+5511955550001"], ["bia@exemplo.com"])).toBeNull(); // ambíguo
    expect(await achar(["+5511000000000"], [])).toBeNull();
    await db.query("update public.clientes set anonimizado_em = now() where id=$1", [a]);
    expect(await achar(["+5511955550001"], [])).toBeNull();
  });
});

describe("limpeza de bloqueios do Google", () => {
  const bloqueio = async (p: string, ev: string, h: string) =>
    db.query("select public.google_bloqueio_upsert($1,$2,$3,$4::timestamptz,$5::timestamptz,'Google: x')", [c.clinicaA, p, ev, await em(6, h), await em(6, "18:00")]);
  const contar = async () => (await um<{ n: number }>("select count(*)::int as n from public.bloqueios where google_event_id is not null")).n;
  const folgas = async () => (await um<{ n: number }>("select count(*)::int as n from public.bloqueios where tipo = 'folga'")).n;

  it("por profissional remove só os dele (e as pendências de 'evento de fora'); da clínica toda remove tudo; bloqueio manual fica", async () => {
    await bloqueio(prof, "e1", "09:00");
    await bloqueio(prof2, "e2", "09:00");
    await db.query("insert into public.bloqueios (clinica_id, profissional_id, inicio, fim, tipo) values ($1,$2,$3::timestamptz,$4::timestamptz,'folga')", [c.clinicaA, prof, await em(7, "09:00"), await em(7, "12:00")]);
    await db.query("select public.google_pendencia_registrar($1,$2,'e1','sem_cliente','x',now(),now() + interval '1 hour')", [c.clinicaA, prof]);
    await db.query("select public.google_pendencia_registrar($1,$2,'e1','excluido_no_google','x',now(),now() + interval '1 hour')", [c.clinicaA, prof]);
    expect((await um<{ n: number }>("select public.google_limpar_bloqueios($1,$2) as n", [c.clinicaA, prof])).n).toBe(1);
    expect(await contar()).toBe(1); // sobrou o do prof2
    expect((await q<{ tipo: string }>("select tipo from public.google_pendencias where resolvida_em is null")).map((a) => a.tipo)).toEqual(["excluido_no_google"]);
    expect(await folgas()).toBe(1);
    await db.query("select public.google_limpar_bloqueios($1, null)", [c.clinicaA]);
    expect(await contar()).toBe(0);
    expect(await folgas()).toBe(1);
  });

  it("não mexe em outra clínica", async () => {
    await bloqueio(prof, "e1", "09:00");
    await db.query("select public.google_limpar_bloqueios($1, null)", [c.clinicaB]);
    expect(await contar()).toBe(1);
  });

  it("evento que sumiu encerra só as pendências de 'evento de fora'", async () => {
    const reg = (tipo: string) => db.query("select public.google_pendencia_registrar($1,$2,'e5',$3,'x',now(),now() + interval '1 hour')", [c.clinicaA, prof, tipo]);
    await reg("cliente_identificado");
    await reg("conflito_horario");
    expect((await um<{ n: number }>("select public.google_pendencias_resolver_evento($1,'e5') as n", [c.clinicaA])).n).toBe(1);
    expect((await q("select 1 from public.google_pendencias where resolvida_em is null")).length).toBe(1);
  });
});

describe("acesso", () => {
  it("segredos e filas não são visíveis ao navegador; internas só service_role", async () => {
    for (const t of ["google_config", "google_outbox", "google_app"])
      await expect(comoUsuario(db, c.adminA, () => db.query(`select * from public.${t}`))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => db.query("insert into public.google_calendarios (clinica_id, profissional_id, calendario_id) values ($1,$2,'x')", [c.clinicaA, prof]))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => db.query("select * from public.google_outbox_reservar(5)"))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => db.query("select public.google_achar_cliente($1,'{}','{}')", [c.clinicaA]))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => db.query("select public.google_limpar_bloqueios($1, null)", [c.clinicaA]))).rejects.toThrow(/permission denied/i);
    await expect(comoAnonimo(db, () => db.query("select * from public.google_calendarios"))).rejects.toThrow(/permission denied/i);
  });

  it("0028 e 0029: o arquivo que o usuário roda é igual à migration e pode ser rodado de novo", async () => {
    const { readFileSync } = await import("node:fs");
    const unico = readFileSync("supabase/atualizar-0028-e-0029.sql", "utf8");
    expect(unico).toContain(readFileSync("supabase/migrations/0028_google_app.sql", "utf8"));
    expect(unico).toContain(readFileSync("supabase/migrations/0029_widget_iphone.sql", "utf8"));
    await db.exec(unico);
  });

  it("calendários: admin/atendente leem; profissional e outra clínica não", async () => {
    await mapear(prof, "cal-a");
    expect((await comoUsuario(db, c.atendenteA, () => db.query("select id from public.google_calendarios"))).rows).toHaveLength(1);
    expect((await comoUsuario(db, c.profissionalA, () => db.query("select id from public.google_calendarios"))).rows).toHaveLength(0);
    expect((await comoUsuario(db, c.adminB, () => db.query("select id from public.google_calendarios"))).rows).toHaveLength(0);
  });
});
