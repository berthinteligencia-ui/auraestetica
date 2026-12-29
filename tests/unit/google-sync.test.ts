import { beforeEach, describe, expect, it, vi } from "vitest";

type Reg = { tabela: string; ops: [string, unknown[]][] };
const estado = vi.hoisted(() => ({
  chamadas: [] as { nome: string; args: Record<string, unknown> }[],
  regs: [] as { tabela: string; ops: [string, unknown[]][] }[],
  rpc: {} as Record<string, { data: unknown; error: { message: string } | null }>,
  agendamento: null as Record<string, unknown> | null,
  conectadas: [] as { clinica_id: string }[],
  listar: vi.fn(),
  inserir: vi.fn(),
  atualizar: vi.fn(),
  remover: vi.fn(),
  renovar: vi.fn(),
  marcarErro: vi.fn(async () => undefined),
  lerConfig: vi.fn(),
  credenciais: vi.fn(async (): Promise<unknown> => ({ clientId: "id", clientSecret: "s" })),
  calendarios: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  criarClienteAdmin: () => ({
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.chamadas.push({ nome, args });
      return estado.rpc[nome] ?? { data: null, error: null };
    },
    from: (tabela: string) => {
      const reg: Reg = { tabela, ops: [] };
      estado.regs.push(reg);
      const resultado = () => {
        if (tabela === "agendamentos") return { data: estado.agendamento, error: null };
        if (tabela === "google_config") return { data: estado.conectadas, error: null };
        if (tabela === "clinicas") return { data: { fuso_horario: "America/Sao_Paulo" }, error: null };
        return { data: null, error: null };
      };
      const p: unknown = new Proxy({}, {
        get(_, prop: string) {
          if (prop === "then") return (res: (v: unknown) => unknown) => res(resultado());
          if (prop === "maybeSingle" || prop === "single") return () => Promise.resolve(resultado());
          return (...args: unknown[]) => { reg.ops.push([prop, args]); return p; };
        },
      });
      return p;
    },
  }),
}));
vi.mock("@/modules/google/dados", () => ({ lerConfigGoogle: estado.lerConfig, lerCredenciais: estado.credenciais, marcarErroAutorizacao: estado.marcarErro, calendariosDaClinica: estado.calendarios }));
vi.mock("@/modules/google/api", async (orig) => ({
  ...(await orig<typeof import("@/modules/google/api")>()),
  listarEventos: estado.listar,
  inserirEvento: estado.inserir,
  atualizarEvento: estado.atualizar,
  removerEvento: estado.remover,
  renovarAcesso: estado.renovar,
}));

import { ErroAutorizacaoGoogle } from "@/modules/google/api";
import { aplicarEvento, enviarFila, processarGoogle, sincronizarCalendario } from "@/modules/google/sync";
import { criarClienteAdmin } from "@/lib/supabase/admin";

const AG_ID = "0b6f3f0e-7d3a-4c1e-9a55-1f2f6a7a9c10";
const ctx = { clinicaId: "c1", profissionalId: "p1", fuso: "America/Sao_Paulo" };
const admin = () => criarClienteAdmin();
const ev = (extra = {}) => ({ id: "ev1", etag: '"e"', status: "confirmed" as const, summary: "Reunião", start: { dateTime: "2999-12-14T10:00:00-03:00" }, end: { dateTime: "2999-12-14T11:00:00-03:00" }, ...extra });
const nomes = () => estado.chamadas.map((c) => c.nome);
const chamada = (nome: string) => estado.chamadas.find((c) => c.nome === nome)?.args;
const cal = { id: "k1", clinicaId: "c1", profissionalId: "p1", calendarioId: "cal@x.com", calendarioNome: "Cal", syncToken: "velho" as string | null, pageToken: null as string | null, ultimaSincronizacaoEm: null, ultimoErro: null, ignorados: 0 };
const updates = () => estado.regs.filter((r) => r.tabela === "google_calendarios").flatMap((r) => r.ops.filter(([o]) => o === "update").map(([, a]) => a[0] as Record<string, unknown>));

beforeEach(() => {
  estado.chamadas.length = 0;
  estado.regs.length = 0;
  estado.rpc = {};
  estado.agendamento = null;
  estado.conectadas = [];
  for (const f of [estado.inserir, estado.atualizar, estado.remover, estado.listar, estado.renovar, estado.marcarErro, estado.lerConfig, estado.calendarios]) f.mockReset();
});

describe("aplicarEvento", () => {
  it("evento de fora sem contato: só bloqueia o horário (sem pendência)", async () => {
    await aplicarEvento(admin(), ctx, ev());
    expect(nomes()).toEqual(["google_bloqueio_upsert"]);
    expect(chamada("google_bloqueio_upsert")).toMatchObject({ p_clinica: "c1", p_profissional: "p1", p_event_id: "ev1", p_motivo: "Google Agenda: Reunião" });
  });

  it("com telefone: cliente único → 'cliente_identificado'; sem cliente → 'sem_cliente'", async () => {
    estado.rpc.google_achar_cliente = { data: "cli-1", error: null };
    await aplicarEvento(admin(), ctx, ev({ summary: "Maria 11 99999-0001" }));
    expect(chamada("google_pendencia_registrar")).toMatchObject({ p_tipo: "cliente_identificado", p_cliente: "cli-1" });
    expect((chamada("google_achar_cliente")?.p_telefones as string[])).toEqual(expect.arrayContaining(["+5511999990001", "+551199990001"]));
    estado.chamadas.length = 0;
    estado.rpc.google_achar_cliente = { data: null, error: null };
    await aplicarEvento(admin(), ctx, ev({ summary: "Maria 11 99999-0001" }));
    expect(chamada("google_pendencia_registrar")).toMatchObject({ p_tipo: "sem_cliente", p_cliente: null });
  });

  it("eco de evento nosso, já igual ao agendamento: não faz nada (sem laço)", async () => {
    estado.agendamento = { id: AG_ID, status: "confirmado", inicio: "2999-12-14T13:00:00Z", fim: "2999-12-14T14:00:00Z", profissional_id: "p1" };
    await aplicarEvento(admin(), ctx, ev({ extendedProperties: { private: { origem: "clinica", agendamento_id: AG_ID } } }));
    expect(nomes()).toEqual([]);
  });

  it("novo início no Google → agenda_remarcar SEM encaixe (regras da agenda valem) e vincula o etag", async () => {
    estado.agendamento = { id: AG_ID, status: "confirmado", inicio: "2999-12-15T13:00:00Z", fim: "2999-12-15T14:00:00Z", profissional_id: "p1" };
    await aplicarEvento(admin(), ctx, ev());
    expect(chamada("agenda_remarcar")).toMatchObject({ p_clinica: "c1", p_id: AG_ID, p_encaixe: false, p_novo_inicio: "2999-12-14T13:00:00.000Z" });
    expect(nomes()).toContain("google_vincular_evento");
  });

  it("remarcação recusada pelo banco → pendência 'conflito_horario' com o motivo, sem vincular", async () => {
    estado.agendamento = { id: AG_ID, status: "confirmado", inicio: "2999-12-15T13:00:00Z", fim: "2999-12-15T14:00:00Z", profissional_id: "p1" };
    estado.rpc.agenda_remarcar = { data: null, error: { message: "Horário indisponível: já existe um agendamento neste período." } };
    await aplicarEvento(admin(), ctx, ev());
    expect(chamada("google_pendencia_registrar")).toMatchObject({ p_tipo: "conflito_horario", p_agendamento: AG_ID });
    expect(String(chamada("google_pendencia_registrar")?.p_resumo)).toContain("Horário indisponível");
    expect(nomes()).not.toContain("google_vincular_evento");
  });

  it("evento nosso apagado no Google → pendência, NUNCA cancela a consulta", async () => {
    estado.agendamento = { id: AG_ID, status: "confirmado", inicio: "2999-12-14T13:00:00Z", fim: "2999-12-14T14:00:00Z", profissional_id: "p1" };
    await aplicarEvento(admin(), ctx, { id: "ev1", status: "cancelled" });
    expect(nomes()).toEqual(["google_pendencia_registrar"]);
    expect(chamada("google_pendencia_registrar")).toMatchObject({ p_tipo: "excluido_no_google" });
    expect(nomes()).not.toContain("agenda_status");
  });

  it("rastro de outra agenda (profissional trocado) não manda no agendamento", async () => {
    estado.agendamento = { id: AG_ID, status: "confirmado", inicio: "2999-12-14T13:00:00Z", fim: "2999-12-14T14:00:00Z", profissional_id: "OUTRO" };
    await aplicarEvento(admin(), ctx, { id: "ev1", status: "cancelled" });
    expect(nomes()).toEqual(["google_bloqueio_remover", "google_pendencias_resolver_evento"]);
  });

  it("evento de fora apagado/liberado no Google: remove o bloqueio e encerra a pendência dele", async () => {
    await aplicarEvento(admin(), ctx, { id: "ev1", status: "cancelled" });
    expect(nomes()).toEqual(["google_bloqueio_remover", "google_pendencias_resolver_evento"]);
  });

  it("evento recorrente é ignorado e contado como não suportado", async () => {
    const r = await aplicarEvento(admin(), ctx, ev({ recurrence: ["RRULE:FREQ=DAILY"] }));
    expect(r.ignoradoNaoSuportado).toBe(true);
    expect(nomes()).toEqual([]);
  });
});

describe("sincronizarCalendario", () => {
  const pagina = (extra = {}) => ({ itens: [], proximaPagina: null, syncToken: "novo", tokenExpirado: false, ...extra });

  it("410: limpa o token e refaz a sincronização completa (sem tratar como erro)", async () => {
    estado.listar.mockResolvedValueOnce(pagina({ tokenExpirado: true, syncToken: null })).mockResolvedValueOnce(pagina({ itens: [ev()] }));
    const n = await sincronizarCalendario(admin(), "at", cal, ctx);
    expect(n).toBe(1);
    expect(estado.listar.mock.calls[0][2]).toMatchObject({ syncToken: "velho" });
    expect(estado.listar.mock.calls[1][2]).toMatchObject({ syncToken: null });
    const u = updates();
    expect(u[0]).toEqual({ sync_token: null, page_token: null });
    expect(u.at(-1)).toMatchObject({ sync_token: "novo", ultimo_erro: null });
  });

  it("410 também na sincronização completa → erro (sem laço infinito)", async () => {
    estado.listar.mockResolvedValue(pagina({ tokenExpirado: true, syncToken: null }));
    await expect(sincronizarCalendario(admin(), "at", { ...cal, syncToken: null }, ctx)).rejects.toThrow(/410/);
    expect(estado.listar).toHaveBeenCalledTimes(1);
  });

  it("junta várias páginas e só avança o token no final", async () => {
    estado.listar.mockResolvedValueOnce(pagina({ itens: [ev({ id: "a" })], proximaPagina: "p2", syncToken: null })).mockResolvedValueOnce(pagina({ itens: [ev({ id: "b" })], syncToken: "final" }));
    expect(await sincronizarCalendario(admin(), "at", cal, ctx)).toBe(2);
    expect(estado.listar.mock.calls[1][2]).toMatchObject({ pageToken: "p2" });
    expect(updates()[0]).toMatchObject({ page_token: "p2" }); // ponto de retomada
    expect(updates().at(-1)).toMatchObject({ sync_token: "final", page_token: null });
    expect(updates().filter((u) => u.sync_token === "final")).toHaveLength(1);
  });

  it("agenda enorme: depois de 20 páginas guarda o ponto de retomada, NÃO avança o sync token e não é erro", async () => {
    estado.listar.mockResolvedValue(pagina({ itens: [ev({ id: "x" })], proximaPagina: "proxima", syncToken: null }));
    expect(await sincronizarCalendario(admin(), "at", { ...cal, syncToken: null }, ctx)).toBe(20);
    expect(estado.listar).toHaveBeenCalledTimes(20);
    expect(updates().at(-1)).toMatchObject({ page_token: "proxima", ultimo_erro: null });
    expect(updates().some((u) => u.sync_token)).toBe(false);
    expect(updates().some((u) => "ultima_sincronizacao_em" in u)).toBe(false); // a próxima execução continua sem esperar o intervalo
  });

  it("retoma da página guardada, com o mesmo syncToken, e conclui", async () => {
    estado.listar.mockResolvedValueOnce(pagina({ itens: [ev({ id: "y" })], syncToken: "final" }));
    await sincronizarCalendario(admin(), "at", { ...cal, syncToken: null, pageToken: "guardada" }, ctx);
    expect(estado.listar.mock.calls[0][2]).toEqual({ syncToken: null, pageToken: "guardada" });
    expect(updates().at(-1)).toMatchObject({ sync_token: "final", page_token: null });
  });

  it("página guardada vencida (410): descarta o ponto de retomada e refaz do zero", async () => {
    estado.listar.mockResolvedValueOnce(pagina({ tokenExpirado: true, syncToken: null })).mockResolvedValueOnce(pagina({ syncToken: "novo" }));
    await sincronizarCalendario(admin(), "at", { ...cal, syncToken: null, pageToken: "velha" }, ctx);
    expect(estado.listar.mock.calls[1][2]).toEqual({ syncToken: null, pageToken: null });
    expect(updates().at(-1)).toMatchObject({ sync_token: "novo", page_token: null });
  });

  it("falha ao aplicar um evento NÃO avança o token (a próxima rodada tenta de novo)", async () => {
    estado.listar.mockResolvedValueOnce(pagina({ itens: [ev()] }));
    estado.rpc.google_bloqueio_upsert = { data: null, error: { message: "fim <= inicio" } };
    await expect(sincronizarCalendario(admin(), "at", cal, ctx)).rejects.toThrow();
    expect(updates()).toHaveLength(0);
  });
});

describe("processarGoogle", () => {
  it("ninguém conectou o Google: desligado, sem erros e sem mexer na fila", async () => {
    expect(await processarGoogle()).toMatchObject({ configurado: false, erros: [] });
    expect(estado.chamadas).toHaveLength(0);
  });

  it("renova o acesso com as credenciais da própria clínica; sem elas, não chama o Google", async () => {
    estado.conectadas = [{ clinica_id: "c1" }];
    estado.lerConfig.mockResolvedValue({ clinicaId: "c1", refreshToken: "rt", status: "conectado", email: null, erro: null });
    estado.renovar.mockResolvedValue("at");
    estado.calendarios.mockResolvedValue([]);
    await processarGoogle();
    expect(estado.credenciais).toHaveBeenCalledWith("c1");
    expect(estado.renovar).toHaveBeenCalledWith({ clientId: "id", clientSecret: "s" }, "rt");
    estado.renovar.mockClear();
    estado.credenciais.mockResolvedValueOnce(null);
    expect((await processarGoogle()).erros).toEqual([]);
    expect(estado.renovar).not.toHaveBeenCalled();
  });

  it("autorização revogada (invalid_grant): marca a conexão e não acumula erro a cada execução", async () => {
    estado.conectadas = [{ clinica_id: "c1" }];
    estado.lerConfig.mockResolvedValue({ clinicaId: "c1", refreshToken: "rt", status: "conectado", email: null, erro: null });
    estado.renovar.mockRejectedValue(new ErroAutorizacaoGoogle("revogado", 400, "invalid_grant"));
    const r = await processarGoogle();
    expect(estado.marcarErro).toHaveBeenCalledWith("c1", expect.stringMatching(/Conecte novamente/));
    expect(r.erros).toEqual([]);
    expect(r.calendariosSincronizados).toBe(0);
  });
});

describe("enviarFila (sistema → Google)", () => {
  const dados = (extra = {}) => ({ id: AG_ID, clinica_id: "c1", status: "confirmado", inicio: "2999-12-14T13:00:00Z", fim: "2999-12-14T13:30:00Z", google_event_id: null, servico: "Limpeza", cliente_primeiro_nome: "Maria", profissional: "Dra. A", sala: null, fuso: "America/Sao_Paulo", calendario_id: "cal@x.com", ...extra });
  const item = (extra = {}) => ({ agendamento_id: AG_ID, clinica_id: "c1", tentativas: 0, remover_de: null, ...extra });
  const montar = (d: object, it: object = item()) => {
    estado.rpc.google_outbox_reservar = { data: [it], error: null };
    estado.rpc.google_dados_agendamento = { data: [d], error: null };
  };
  const token = async () => "at";
  const concluir = () => estado.chamadas.filter((c) => c.nome === "google_outbox_concluir").map((c) => c.args);

  it("cria o evento com id determinístico, vincula id+etag e conclui o item", async () => {
    montar(dados());
    estado.inserir.mockResolvedValue({ id: "id-evento", etag: '"e1"' });
    expect(await enviarFila(admin(), token)).toEqual({ enviados: 1, falhas: 0 });
    expect(estado.inserir.mock.calls[0][1]).toBe("cal@x.com");
    expect(estado.inserir.mock.calls[0][2]).toMatchObject({ id: AG_ID.replace(/-/g, ""), summary: "Limpeza — Maria" });
    expect(chamada("google_vincular_evento")).toMatchObject({ p_agendamento: AG_ID, p_event_id: "id-evento", p_etag: '"e1"' });
    expect(concluir()).toEqual([{ p_agendamento: AG_ID, p_ok: true }]);
  });

  it("409 (id já existe): reaproveita o evento com PUT em vez de duplicar", async () => {
    montar(dados());
    estado.inserir.mockResolvedValue({ existe: true });
    estado.atualizar.mockResolvedValue({ id: AG_ID.replace(/-/g, ""), etag: '"e2"' });
    expect((await enviarFila(admin(), token)).enviados).toBe(1);
    expect(estado.atualizar.mock.calls[0][2]).toBe(AG_ID.replace(/-/g, ""));
  });

  it("já vinculado: atualiza (PUT); se sumiu do Google (null), recria", async () => {
    montar(dados({ google_event_id: "evx" }));
    estado.atualizar.mockResolvedValueOnce(null);
    estado.inserir.mockResolvedValue({ id: "evx", etag: null });
    expect((await enviarFila(admin(), token)).enviados).toBe(1);
    expect(estado.atualizar.mock.calls[0][2]).toBe("evx");
    expect(estado.inserir).toHaveBeenCalledTimes(1);
  });

  it("cancelado: remove o evento; sem evento vinculado não chama o Google", async () => {
    montar(dados({ status: "cancelado", google_event_id: "evx" }));
    await enviarFila(admin(), token);
    expect(estado.remover).toHaveBeenCalledWith("at", "cal@x.com", "evx");
    estado.remover.mockClear();
    estado.chamadas.length = 0;
    montar(dados({ status: "cancelado", google_event_id: null }));
    await enviarFila(admin(), token);
    expect(estado.remover).not.toHaveBeenCalled();
    expect(concluir()[0]).toMatchObject({ p_ok: true });
  });

  it("profissional trocado: remove da agenda antiga e cria na nova", async () => {
    montar(dados(), item({ remover_de: "antiga@x.com" }));
    estado.inserir.mockResolvedValue({ id: "n", etag: null });
    await enviarFila(admin(), token);
    expect(estado.remover).toHaveBeenCalledWith("at", "antiga@x.com", AG_ID.replace(/-/g, ""));
    expect(estado.inserir.mock.calls[0][1]).toBe("cal@x.com");
  });

  it("erro do Google: o item volta à fila com o motivo (concluir ok=false), sem derrubar a rodada", async () => {
    montar(dados());
    estado.inserir.mockRejectedValue(new Error("Backend Error"));
    expect(await enviarFila(admin(), token)).toEqual({ enviados: 0, falhas: 1 });
    expect(concluir()).toEqual([{ p_agendamento: AG_ID, p_ok: false, p_erro: "Backend Error" }]);
  });

  it("clínica sem token válido (desconectada): falha o item sem chamar o Google", async () => {
    montar(dados());
    expect((await enviarFila(admin(), async () => null)).falhas).toBe(1);
    expect(estado.inserir).not.toHaveBeenCalled();
  });
});
