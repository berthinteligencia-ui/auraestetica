import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ nome: "Bia", update: vi.fn(), avisar: vi.fn(async () => 0), pendente: null as string | null, equipe: null as string | null, aprovados: null as unknown, rpc: vi.fn(), enviar: vi.fn(), parar: vi.fn(), gerar: vi.fn() }));
vi.mock("@/modules/whatsapp/conexao", () => ({ enviarTexto: m.enviar, enviarTextoComEspera: m.enviar, mostrarDigitando: () => ({ parar: m.parar }) }));
vi.mock("@/modules/alertas/runner", () => ({ processarAlertas: m.avisar }));
vi.mock("@/modules/agente/dados", () => ({ iaDaClinica: async () => ({}) }));
vi.mock("@/modules/agente/agente", () => ({ ErroAgente: class extends Error {}, gerarResposta: m.gerar }));
vi.mock("@/modules/agente/ferramentas", () => ({ consultasDoCliente: async () => [] }));
vi.mock("@/lib/crypto/aesgcm", () => ({ cifrar: (t: string) => t, decifrar: (t: string) => t }));
vi.mock("@/lib/supabase/admin", () => {
  const linhas: Record<string, unknown> = {
    conversas: { jid: "5573@s.whatsapp.net", clientes: { telefone_e164: "+5573" } },
    config_agente: { nome: "Bia", instrucoes: "", pode_agendar: false },
    clinicas: { nome: "Aura", telefone: null, ramo: null, endereco: null, fuso_horario: "America/Sao_Paulo" },
    clientes: { nome: "Ana" },
    servicos: [],
    mensagens: [{ autor: "cliente", texto_cifrado: "oi", created_at: "2027-01-10T13:00:00Z" }],
  };
  const consulta = (t: string) => {
    const extra = t !== "conversas" ? {} : m.equipe ? { equipe_resposta_cifrada: m.equipe, alerta_numeros: { nome: "Rita", telefone_e164: "+5599" } } : { motivo_transbordo: m.pendente, horarios_aprovados: m.aprovados };
    const nome = t === "config_agente" ? { nome: m.nome } : {};
    const r = Promise.resolve({ data: Array.isArray(linhas[t]) ? linhas[t] : { ...(linhas[t] as object), ...extra, ...nome }, error: null, count: 1 });
    const q: Record<string, unknown> = { then: r.then.bind(r) };
    for (const k of ["select", "eq", "neq", "order", "limit", "single"]) q[k] = () => q;
    q.update = (v: unknown) => (m.update(v), q);
    return q;
  };
  return { criarClienteAdmin: () => ({ rpc: m.rpc, from: consulta }) };
});

import { processarPendentes } from "@/modules/agente/runner";

let liberada: string | null;
let hoje: number;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  liberada = "msg";
  m.nome = "Bia";
  m.equipe = null;
  m.pendente = null;
  m.aprovados = null;
  hoje = 0;
  m.enviar.mockResolvedValueOnce("w1").mockResolvedValue("w2");
  m.gerar.mockResolvedValue({ texto: "Oi, Ana!\n\nQual dia fica melhor?", transferir: null });
  m.rpc.mockImplementation(async (f: string) => ({
    error: null,
    data: f === "conversa_bot_reservar" ? [{ conversa_id: "c", clinica_id: "cl", cliente_id: "x", reserva: "r", versao: 1, tentativas: 1, respostas_hoje: hoje, limite_diario: 40 }] : f === "conversa_bot_liberar" ? liberada : null,
  }));
});
afterEach(() => vi.useRealTimers());
const rodar = async () => {
  const p = processarPendentes();
  await vi.runAllTimersAsync();
  await p;
};

describe("envio da resposta do assistente", () => {
  it("com pedido pendente, continua respondendo e avisa a IA; numa falha, não repete nada ao cliente", async () => {
    m.pendente = "Descrição: quinta à tarde";
    await rodar();
    expect(m.gerar.mock.calls[0][0].variavel).toContain("Pedido aguardando a equipe");
    expect(m.enviar).toHaveBeenCalled();

    m.enviar.mockClear();
    m.gerar.mockRejectedValue(new Error("x"));
    await rodar();
    expect(m.enviar).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith("conversa_transferir", { p_conversa: "c", p_motivo: "Descrição: quinta à tarde" });
  });
  it("espera antes de enviar e manda uma mensagem por parágrafo, com o nome só na primeira", async () => {
    const p = processarPendentes();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(m.enviar).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await p;
    expect(m.enviar.mock.calls.map((c) => c[2])).toEqual(["*Bia (assistente virtual):*\nOi, Ana!", "Qual dia fica melhor?"]);
    expect(m.rpc).toHaveBeenCalledWith("mensagem_marcar", { p_id: "msg", p_ok: true, p_provedor_id: "w1" });
    expect(m.parar).toHaveBeenCalledOnce();
  });
  it("depois da primeira resposta do dia usa só o nome", async () => {
    hoje = 3;
    await rodar();
    expect(m.enviar.mock.calls[0][2]).toBe("*Bia:*\nOi, Ana!");
  });
  it("se o cliente escreveu mais durante a espera, não envia a resposta velha", async () => {
    liberada = null;
    await rodar();
    expect(m.enviar).not.toHaveBeenCalled();
    expect(m.parar).toHaveBeenCalledOnce();
  });
  it("resposta da equipe: repassa ao cliente e avisa quem respondeu, mesmo com o limite do dia atingido", async () => {
    m.equipe = "quinta 15h";
    hoje = 40;
    await rodar();
    expect(m.gerar.mock.calls[0][0]).toMatchObject({ ctx: { equipe: true, podeAgendar: true } });
    expect(m.gerar.mock.calls[0][0].variavel).toContain("quinta 15h");
    expect(m.enviar.mock.calls.at(-1)).toMatchObject(["cl", "+5599", expect.stringContaining("Enviado ao cliente")]);
  });
  it("dúvida da equipe: responde só a ela e o pedido do cliente continua aguardando", async () => {
    m.equipe = "qual horario que ele quer?";
    m.gerar.mockResolvedValue({ texto: "", transferir: null, paraEquipe: "Segunda às 14h." });
    await rodar();
    expect(m.enviar.mock.calls).toEqual([["cl", "+5599", "Segunda às 14h."]]);
    expect(m.rpc.mock.calls.map((x) => x[0])).not.toContain("conversa_bot_liberar");
    expect(m.update).toHaveBeenCalledTimes(1);
    expect(m.update.mock.calls[0][0]).not.toHaveProperty("motivo_transbordo");
  });
  it("horário aprovado: a IA sabe que falta o sim do cliente; vencido, não vale mais", async () => {
    m.aprovados = [{ servico_id: "s", profissional_id: "p", inicio: "2099-01-10T18:00:00Z" }];
    await rodar();
    expect(m.gerar.mock.calls[0][0]).toMatchObject({ ctx: { aprovados: true, equipe: false }, variavel: expect.stringContaining("Horário aprovado pela equipe") });
    m.aprovados = [{ servico_id: "s", profissional_id: "p", inicio: "2020-01-10T18:00:00Z" }];
    await rodar();
    expect(m.gerar.mock.calls[1][0].ctx.aprovados).toBe(false);
  });
  it("se a proposta não chegou ao cliente, ela é descartada", async () => {
    m.equipe = "quinta 15h";
    m.enviar.mockReset().mockRejectedValue(new Error("caiu"));
    await rodar();
    expect(m.update).toHaveBeenCalledWith({ horarios_aprovados: null });
  });
  it("não repete (assistente virtual) quando o nome já foi cadastrado assim", async () => {
    m.nome = "Aura (assistente virtual)";
    await rodar();
    expect(m.enviar.mock.calls[0][2]).toBe("*Aura (assistente virtual):*\nOi, Ana!");
    hoje = 1;
    m.enviar.mockClear();
    await rodar();
    expect(m.enviar.mock.calls[0][2]).toBe("*Aura:*\nOi, Ana!");
  });
  it("se não der para concluir o que a equipe pediu, o cliente não recebe nada", async () => {
    m.equipe = "ok";
    m.gerar.mockResolvedValue({ texto: "x", transferir: "Descrição: falta o horário" });
    await rodar();
    expect(m.enviar).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith("conversa_transferir", { p_conversa: "c", p_motivo: "Descrição: falta o horário" });
  });
  it("pedido de agendamento: primeiro o cliente, depois os responsáveis; se o envio falhar, o pedido não se perde", async () => {
    m.gerar.mockResolvedValue({ texto: "Vou confirmar com a equipe técnica.", transferir: "Tratamento: Botox" });
    await rodar();
    expect(m.avisar.mock.invocationCallOrder[0]).toBeGreaterThan(m.enviar.mock.invocationCallOrder[0]);
    m.avisar.mockClear();
    m.enviar.mockReset().mockRejectedValue(new Error("caiu"));
    await rodar();
    expect(m.rpc).toHaveBeenCalledWith("conversa_transferir", { p_conversa: "c", p_motivo: "Tratamento: Botox" });
    expect(m.avisar).toHaveBeenCalledTimes(1);
  });
  it("falha no envio passa a conversa para a equipe", async () => {
    m.enviar.mockReset().mockRejectedValue(new Error("caiu"));
    await rodar();
    expect(m.rpc).toHaveBeenCalledWith("conversa_transferir", { p_conversa: "c", p_motivo: "A resposta do assistente não foi entregue." });
  });
});
