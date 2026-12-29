import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
let prof: string;
let serv: string;
let servSinal: string;
const JID = "5511911110001@s.whatsapp.net";
const TELS = ["+5511911110001", "+551111110001"];

const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
let seq = 0;
type Entrada = { clinica?: string; jid?: string; tels?: string[]; nome?: string | null; id?: string; celular?: boolean; quando?: string };
const receber = async (o: Entrada = {}) =>
  (await q<{ conversa_id: string; nova: boolean }>("select * from public.conversa_receber($1,$2,$3::text[],$4,$5,'v1:t','texto',$6,$7::timestamptz)", [
    o.clinica ?? c.clinicaA, o.jid ?? JID, o.tels ?? TELS, o.nome === undefined ? "Ana" : o.nome, o.id ?? `M${++seq}`, o.celular ?? false, o.quando ?? new Date().toISOString(),
  ]))[0];
const conversa = async (id: string) => (await q<Record<string, never> & { modo: string; status: string; nao_lidas: number; versao: number; cliente_id: string; motivo_transbordo: string | null; bot_pendente_em: string | null }>("select * from public.conversas where id=$1", [id]))[0];
type Reserva = { conversa_id: string; reserva: string; versao: number; tentativas: number; respostas_hoje: number };
const reservar = (id: string | null = null) => q<Reserva>("select * from public.conversa_bot_reservar($1, 5)", [id]);
const agendarBot = async (id: string) => (await q<{ ok: boolean }>("select public.conversa_bot_agendar($1, 0) as ok", [id]))[0].ok;
const liberar = async (r: Reserva, motivo: string | null = null) =>
  (await q<{ id: string | null }>("select public.conversa_bot_liberar($1,$2,$3,'v1:r',$4) as id", [r.conversa_id, r.reserva, r.versao, motivo]))[0].id;
/** próximo dia (a partir de +3) às hh:mm de Brasília */
const em = async (dias: number, hhmm: string) => (await q<{ t: string }>("select (((current_date + $1::int) + $2::time) at time zone 'America/Sao_Paulo')::text as t", [dias, hhmm]))[0].t;
const agendar = async (conv: string, s: string, inicio: string) => (await q<{ id: string }>("select public.agente_agendar($1,$2,$3,$4::timestamptz) as id", [conv, s, prof, inicio]))[0].id;

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  const ins = async (sql: string, p: unknown[]) => (await q<{ id: string }>(sql, p))[0].id;
  prof = await ins("insert into public.profissionais (clinica_id, nome) values ($1,'Dra. A') returning id", [c.clinicaA]);
  serv = await ins("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Consulta',30,10000) returning id", [c.clinicaA]);
  servSinal = await ins("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos, exige_sinal, sinal_tipo, sinal_percentual) values ($1,'Clareamento',30,50000,true,'percentual',30) returning id", [c.clinicaA]);
  for (const s of [serv, servSinal]) await db.query("insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)", [c.clinicaA, s, prof]);
  for (let d = 0; d < 7; d++) await db.query("insert into public.horarios_trabalho (clinica_id, profissional_id, dia_semana, hora_inicio, hora_fim) values ($1,$2,$3,'08:00','18:00')", [c.clinicaA, prof, d]);
  for (const cl of [c.clinicaA, c.clinicaB]) await db.query("insert into public.whatsapp_config (clinica_id, status) values ($1,'conectado')", [cl]);
});
afterAll(() => db.close());

beforeEach(async () => {
  await db.query("delete from public.agendamentos");
  await db.query("delete from public.conversas");
  await db.query("delete from public.clientes");
  await db.query("update public.config_agente set ativo = true");
  await db.query("update public.whatsapp_config set status = 'conectado'");
});

describe("entrada de mensagens", () => {
  it("primeiro contato cria lead no funil e conversa; repetida não duplica", async () => {
    const a = await receber({ id: "X1" });
    const b = await receber({ id: "X1" });
    expect(a.nova).toBe(true);
    expect(b).toEqual({ conversa_id: a.conversa_id, nova: false });
    const cli = await q<{ nome: string; telefone_e164: string; status: string; slug: string }>("select cl.nome, cl.telefone_e164, cl.status, e.slug from public.clientes cl join public.etapas_funil e on e.id = cl.etapa_funil_id");
    expect(cli).toEqual([{ nome: "Ana", telefone_e164: "+5511911110001", status: "lead", slug: "novo" }]);
    expect((await q("select 1 from public.mensagens")).length).toBe(1);
    expect((await conversa(a.conversa_id)).nao_lidas).toBe(1);
  });

  it("reconhece o cliente cadastrado sem o 9º dígito e não cria outro", async () => {
    await db.query("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Já Cliente','+551111110001')", [c.clinicaA]);
    await receber();
    expect(await q("select nome from public.clientes")).toEqual([{ nome: "Já Cliente" }]);
  });

  it("número escondido (LID) sem telefone não cria cadastro, mas segue a conversa já conhecida", async () => {
    expect(await receber({ jid: "999@lid", tels: [] })).toBeUndefined();
    const a = await receber({ jid: "999@lid" });
    expect((await receber({ jid: "999@lid", tels: [] })).conversa_id).toBe(a.conversa_id);
  });

  it("conversa particular iniciada no celular nunca entra; em conversa existente, pausa o assistente", async () => {
    expect(await receber({ celular: true })).toBeUndefined();
    expect((await q("select 1 from public.clientes")).length).toBe(0);
    const a = await receber();
    await agendarBot(a.conversa_id);
    await receber({ celular: true });
    const v = await conversa(a.conversa_id);
    expect([v.modo, v.nao_lidas, v.bot_pendente_em]).toEqual(["humano", 0, null]);
  });

  it("as clínicas não se misturam", async () => {
    const a = await receber();
    const b = await receber({ clinica: c.clinicaB });
    expect(b.conversa_id).not.toBe(a.conversa_id);
    const visiveis = (uid: string) => comoUsuario(db, uid, () => q<{ id: string }>("select id from public.conversas"));
    expect(await visiveis(c.adminA)).toEqual([{ id: a.conversa_id }]);
    expect(await visiveis(c.adminB)).toEqual([{ id: b.conversa_id }]);
    await expect(comoUsuario(db, c.adminB, () => q("select public.conversa_responder($1,'v1:x')", [a.conversa_id]))).rejects.toThrow(/não encontrada/i);
  });

  it("mensagem recente fica depois da resposta já gravada, mesmo com a hora truncada em segundos", async () => {
    const a = await receber();
    await q("select public.conversa_registrar_sistema($1,'v1:s','S1')", [a.conversa_id]);
    await receber({ quando: new Date(Date.now() - 900).toISOString() });
    expect((await q<{ autor: string }>("select autor from public.mensagens order by created_at")).map((m) => m.autor)).toEqual(["cliente", "sistema", "cliente"]);
  });
});

describe("fila do assistente", () => {
  it("desligado ou com a equipe não entra na fila; WhatsApp desconectado não é reservado", async () => {
    const { conversa_id: id } = await receber();
    await db.query("update public.config_agente set ativo = false");
    expect(await agendarBot(id)).toBe(false);
    await db.query("update public.config_agente set ativo = true");
    await db.query("update public.whatsapp_config set status = 'desconectado'");
    expect(await agendarBot(id)).toBe(true);
    expect(await reservar()).toEqual([]);
    await db.query("update public.whatsapp_config set status = 'conectado'");
    await comoUsuario(db, c.atendenteA, () => q("select public.conversa_acao($1,'assumir')", [id]));
    expect(await agendarBot(id)).toBe(false);
  });

  it("uma reserva por vez e a mesma resposta só é liberada uma vez", async () => {
    const { conversa_id: id } = await receber();
    await agendarBot(id);
    const [r] = await reservar(id);
    expect(await reservar(id)).toEqual([]);
    expect(await liberar(r)).toBeTruthy();
    expect(await liberar(r)).toBeNull();
    expect((await q("select 1 from public.mensagens where autor='bot'")).length).toBe(1);
  });

  it("mensagem nova enquanto a IA pensa descarta a resposta velha e permite refazer", async () => {
    const { conversa_id: id } = await receber();
    await agendarBot(id);
    const [r] = await reservar(id);
    await receber();
    await agendarBot(id);
    expect(await liberar(r)).toBeNull();
    const [novo] = await reservar(id);
    expect(novo.versao).toBe(r.versao + 1);
    expect(await liberar(novo)).toBeTruthy();
  });

  it("se a equipe responde antes, o assistente não envia", async () => {
    const { conversa_id: id } = await receber();
    await agendarBot(id);
    const [r] = await reservar(id);
    await comoUsuario(db, c.atendenteA, () => q("select public.conversa_responder($1,'v1:x')", [id]));
    expect(await liberar(r)).toBeNull();
    expect((await conversa(id)).modo).toBe("humano");
  });

  it("transferência deixa a conversa com a equipe e em destaque", async () => {
    const { conversa_id: id } = await receber();
    await agendarBot(id);
    const [r] = await reservar(id);
    await liberar(r, "Quer falar de pagamento");
    const v = await conversa(id);
    expect([v.modo, v.motivo_transbordo, v.nao_lidas]).toEqual(["humano", "Quer falar de pagamento", 1]);
  });

  it("pergunta esperando há mais de 1 h vai para a equipe em vez de receber resposta atrasada", async () => {
    const { conversa_id: id } = await receber();
    await agendarBot(id);
    await db.query("update public.conversas set bot_pendente_em = now() - interval '2 hours'");
    expect(await reservar()).toEqual([]);
    expect((await conversa(id)).modo).toBe("humano");
  });

  it("conversa encerrada que volta a falar recomeça com o assistente", async () => {
    const { conversa_id: id } = await receber();
    await comoUsuario(db, c.atendenteA, () => q("select public.conversa_responder($1,'v1:x')", [id]));
    await comoUsuario(db, c.atendenteA, () => q("select public.conversa_acao($1,'encerrar')", [id]));
    await receber();
    const v = await conversa(id);
    expect([v.modo, v.status]).toEqual(["bot", "aberta"]);
  });
});

describe("ações do assistente na agenda", () => {
  it("marca em horário livre, remarca, confirma e cancela a consulta do próprio cliente", async () => {
    const { conversa_id: id } = await receber();
    const ag = await agendar(id, serv, await em(4, "10:00"));
    await q("select public.agente_remarcar($1,$2,$3::timestamptz)", [id, ag, await em(5, "11:00")]);
    await q("select public.agente_mudar_status($1,$2,'confirmado')", [id, ag]);
    const linha = async () => (await q<{ status: string; certo: boolean }>("select status, inicio = $2::timestamptz as certo from public.agendamentos where id=$1", [ag, await em(5, "11:00")]))[0];
    expect(await linha()).toEqual({ status: "confirmado", certo: true });
    await q("select public.agente_mudar_status($1,$2,'cancelado')", [id, ag]);
    expect((await linha()).status).toBe("cancelado");
  });

  it("recusa horário fora do expediente, ocupado e serviço com sinal", async () => {
    const { conversa_id: id } = await receber();
    await expect(agendar(id, serv, await em(4, "22:00"))).rejects.toThrow(/indisponível/i);
    await agendar(id, serv, await em(4, "10:00"));
    const outra = await receber({ jid: "5511922220002@s.whatsapp.net", tels: ["+5511922220002"] });
    await expect(agendar(outra.conversa_id, serv, await em(4, "10:00"))).rejects.toThrow(/indisponível/i);
    await expect(agendar(id, servSinal, await em(4, "14:00"))).rejects.toThrow(/sinal/i);
  });

  it("não mexe na agenda depois que a equipe assume", async () => {
    const { conversa_id: id } = await receber();
    const ag = await agendar(id, serv, await em(4, "10:00"));
    await comoUsuario(db, c.atendenteA, () => q("select public.conversa_acao($1,'assumir')", [id]));
    await expect(agendar(id, serv, await em(5, "10:00"))).rejects.toThrow(/equipe assumiu/i);
    await expect(q("select public.agente_mudar_status($1,$2,'cancelado')", [id, ag])).rejects.toThrow(/não encontrada/i);
  });

  it("não alcança a consulta de outro cliente", async () => {
    const a = await receber();
    const b = await receber({ jid: "5511922220002@s.whatsapp.net", tels: ["+5511922220002"] });
    const ag = await agendar(a.conversa_id, serv, await em(4, "10:00"));
    await expect(q("select public.agente_mudar_status($1,$2,'cancelado')", [b.conversa_id, ag])).rejects.toThrow(/não encontrada/i);
    await expect(q("select public.agente_remarcar($1,$2,$3::timestamptz)", [b.conversa_id, ag, await em(5, "10:00")])).rejects.toThrow(/não encontrada/i);
  });
});

describe("resposta a lembrete x conversa em andamento", () => {
  const responder = async (acao: string) => (await q<{ resultado: string }>("select resultado from public.lembretes_processar_resposta($1,$2::text[],$3)", [c.clinicaA, TELS, acao]))[0].resultado;
  /** conversa + consulta pré-agendada com um lembrete enviado há 1 h */
  const comLembrete = async () => {
    const { conversa_id: id } = await receber({ quando: new Date(Date.now() - 7200_000).toISOString() });
    const ag = await agendar(id, serv, await em(4, "10:00"));
    await db.query("update public.agendamentos set status = 'pre_agendado' where id = $1", [ag]).catch(() => {});
    const { cliente_id } = await conversa(id);
    await db.query("insert into public.lembretes (clinica_id, agendamento_id, cliente_id, enviar_em, status, enviado_em) values ($1,$2,$3, now() - interval '61 minutes', 'enviado', now() - interval '1 hour')", [c.clinicaA, ag, cliente_id]);
    return { id, ag };
  };

  it("logo depois do lembrete, a resposta curta vale para ele", async () => {
    await comLembrete();
    expect(await responder("confirmar")).toMatch(/confirmado/);
  });

  it("se o assistente ou a equipe escreveu depois, não mexe na consulta do lembrete", async () => {
    const bot = await comLembrete();
    await agendarBot(bot.id);
    await liberar((await reservar(bot.id))[0]);
    expect(await responder("cancelar")).toBe("sem_lembrete");
    expect((await q<{ status: string }>("select status from public.agendamentos where id=$1", [bot.ag]))[0].status).not.toBe("cancelado");
  });

  it("vale também para mensagem enviada pela equipe; envio que falhou não conta", async () => {
    const { id } = await comLembrete();
    const [m] = await comoUsuario(db, c.atendenteA, () => q<{ id: string }>("select public.conversa_responder($1,'v1:x') as id", [id]));
    expect(await responder("confirmar")).toBe("sem_lembrete");
    await q("select public.mensagem_marcar($1,false,null,'x')", [m.id]);
    expect(await responder("confirmar")).toMatch(/confirmado/);
  });
});

describe("importação do histórico", () => {
  const importar = async (msgs: { id: string; celular?: boolean; quando: string }[], nome: string | null = null) =>
    (await q<{ n: number }>("select public.conversa_importar($1,$2,$3::text[],$4,$5::jsonb) as n", [c.clinicaA, JID, TELS, nome, JSON.stringify(msgs.map((m) => ({ tipo: "texto", texto: "v1:t", celular: false, ...m })))]))[0].n;
  const antigas = [{ id: "H1", quando: "2026-01-10T10:00:00Z" }, { id: "H2", celular: true, quando: "2026-01-10T10:05:00Z" }];

  it("entra com a equipe, sem não lidas, fora do funil e sem duplicar", async () => {
    expect(await importar(antigas)).toBe(2);
    expect(await importar(antigas)).toBe(0);
    const [conv] = await q<{ id: string; modo: string; nao_lidas: number; certo: boolean }>("select id, modo, nao_lidas, ultima_mensagem_em = '2026-01-10T10:05:00Z' as certo from public.conversas");
    expect([conv.modo, conv.nao_lidas, conv.certo]).toEqual(["humano", 0, true]);
    expect(await q("select nome, origem, etapa_funil_id from public.clientes")).toEqual([{ nome: "Contato do WhatsApp", origem: "WhatsApp (histórico)", etapa_funil_id: null }]);
    expect(await agendarBot(conv.id)).toBe(false);
    await q("select public.conversa_nomear($1,$2::jsonb)", [c.clinicaA, JSON.stringify([{ telefone: TELS[0], nome: "Ana" }])]);
    expect(await q("select nome from public.clientes")).toEqual([{ nome: "Ana" }]);
  });

  it("não muda o estado de conversa que já existe", async () => {
    const { conversa_id: id } = await receber();
    await importar(antigas, "Outro");
    const v = await conversa(id);
    expect([v.modo, v.status, v.nao_lidas]).toEqual(["bot", "aberta", 1]);
    expect((await q("select 1 from public.mensagens")).length).toBe(3);
  });

  it("reimportar completa a mídia de mensagens antigas; apagar a conversa põe o arquivo na fila de exclusão", async () => {
    await importar(antigas);
    const comMidia = [{ ...antigas[0], midia_mime: "image/jpeg", midia_tamanho: 10, midia_ref: "v1:r" }];
    expect(await importar(comMidia)).toBe(1);
    expect(await importar(comMidia)).toBe(0);
    await db.query("update public.mensagens set midia_caminho = 'a/b/c' where provedor_id = 'H1'");
    const [{ cliente_id }] = await q<{ cliente_id: string }>("select cliente_id from public.conversas");
    await comoUsuario(db, c.adminA, () => q("select public.anonimizar_cliente($1)", [cliente_id]));
    expect(await q("select caminho from public.midias_apagar")).toEqual([{ caminho: "a/b/c" }]);
    await expect(comoUsuario(db, c.adminA, () => q("select * from public.midias_apagar"))).rejects.toThrow(/permission denied/i);
    await expect(q("update public.mensagens set midia_mime = 'text/html'")).resolves.toBeDefined(); // sem linhas
    await receber();
    await expect(q("update public.mensagens set midia_mime = 'text/html'")).rejects.toThrow(/check constraint/i);
  });

  it("só o servidor pode importar", async () => {
    await expect(comoUsuario(db, c.adminA, () => q("select public.conversa_importar($1,'1@lid','{}','x','[]')", [c.clinicaA]))).rejects.toThrow(/permission denied/i);
  });
});

describe("permissões e LGPD", () => {
  it("profissional e financeiro não leem nem respondem conversas; ninguém grava direto na tabela", async () => {
    const { conversa_id: id } = await receber();
    for (const uid of [c.profissionalA, c.financeiroA]) {
      expect(await comoUsuario(db, uid, () => q("select 1 from public.conversas"))).toEqual([]);
      expect(await comoUsuario(db, uid, () => q("select 1 from public.mensagens"))).toEqual([]);
      await expect(comoUsuario(db, uid, () => q("select public.conversa_responder($1,'v1:x')", [id]))).rejects.toThrow(/permissão/i);
    }
    await expect(comoUsuario(db, c.adminA, () => q("update public.conversas set modo='bot'"))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => q("select public.agente_mudar_status($1,$1,'cancelado')", [id]))).rejects.toThrow(/permission denied/i);
  });

  it("só o administrador muda a configuração do assistente", async () => {
    const mudar = (uid: string) => comoUsuario(db, uid, () => q("update public.config_agente set nome='Bia' returning clinica_id"));
    expect(await mudar(c.atendenteA)).toEqual([]);
    expect(await mudar(c.adminA)).toEqual([{ clinica_id: c.clinicaA }]);
  });

  it("a chave da IA nunca chega ao navegador, nem para o administrador", async () => {
    await q("insert into public.agente_chaves (clinica_id, provedor, chave_cifrada, final) values ($1,'gemini','v1:x','abcd')", [c.clinicaA]);
    await expect(comoUsuario(db, c.adminA, () => q("select * from public.agente_chaves"))).rejects.toThrow(/permission denied/i);
    await expect(q("update public.config_agente set provedor = 'outro'")).rejects.toThrow(/check constraint/i);
  });

  it("abrir conversa pela ficha é idempotente", async () => {
    const cli = (await q<{ id: string }>("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Bia','+5511933330003') returning id", [c.clinicaA]))[0].id;
    const abrir = () => comoUsuario(db, c.atendenteA, () => q<{ id: string }>("select public.conversa_abrir($1) as id", [cli]));
    expect(await abrir()).toEqual(await abrir());
  });

  it("anonimizar o cliente apaga a conversa inteira", async () => {
    const { conversa_id: id } = await receber();
    const { cliente_id } = await conversa(id);
    await comoUsuario(db, c.adminA, () => q("select public.anonimizar_cliente($1)", [cliente_id]));
    expect(await q("select 1 from public.mensagens")).toEqual([]);
    expect(await q("select 1 from public.conversas")).toEqual([]);
  });
});
