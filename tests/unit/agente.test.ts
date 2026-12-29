import type Anthropic from "@anthropic-ai/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const linhas = vi.hoisted(() => ({ atual: [] as unknown[] }));
/** qualquer consulta encadeada devolve as linhas atuais (vazio por padrão) */
const consulta = vi.hoisted(() => () => {
  const p: object = new Proxy(() => {}, { get: (_t, k) => (k === "then" ? (f: (v: unknown) => void) => f({ data: linhas.atual, error: null }) : () => p) });
  return p;
});
vi.mock("@/lib/supabase/admin", () => ({ criarClienteAdmin: () => ({ rpc, from: consulta }) }));
vi.mock("@/modules/whatsapp/conexao", () => ({ enviarTexto: vi.fn(), mostrarDigitando: vi.fn() }));

import { gerarResposta, listarModelos } from "@/modules/agente/agente";
import { definirFerramentas, executarFerramenta, resumirHorarios } from "@/modules/agente/ferramentas";
import { ErroIa, limiteGemini } from "@/modules/agente/ia";
import { contextoDaConversa, instrucaoDaEquipe, limparResposta, nomeSeguro, promptDaClinica } from "@/modules/agente/prompt";
import { dividirMensagens, tempoDigitando } from "@/modules/agente/ritmo";
import { montarHistorico, motivoDaFalha } from "@/modules/agente/runner";

const ID = "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f";
const FUSO = "America/Sao_Paulo";
const ctx = { clinicaId: "cl", clienteId: "cli", conversaId: "conv", fuso: FUSO, podeAgendar: true };
const comEquipe = { ...ctx, equipe: true };
const CLAUDE = { provedor: "claude" as const, modelo: "claude-opus-5-6", chave: "k" };
const GEMINI = { provedor: "gemini" as const, modelo: "gemini-3.8-flash", chave: "segredo-gemini" };
const texto = (t: string, stop = "end_turn") => ({ stop_reason: stop, content: [{ type: "text", text: t }] });
const usar = (name: string, input: unknown, stop = "tool_use") => ({ stop_reason: stop, content: [{ type: "tool_use", id: "t1", name, input }] });

function falso(...respostas: unknown[]) {
  const pedidos: { messages: Anthropic.Beta.BetaMessageParam[] }[] = [];
  const create = vi.fn(async (p: { messages: Anthropic.Beta.BetaMessageParam[] }) => {
    pedidos.push({ ...p, messages: [...p.messages] });
    return respostas.shift();
  });
  return { cliente: { beta: { messages: { create } } } as unknown as Pick<Anthropic, "beta">, create, pedidos };
}
const entrada = { estavel: "E", variavel: "V", historico: [{ role: "user" as const, content: "oi" }], ctx };

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: null, error: null });
});

describe("gerarResposta", () => {
  it("devolve o texto final já no formato do WhatsApp", async () => {
    const f = falso(texto("**Olá!** Tudo bem?"));
    expect(await gerarResposta(entrada, CLAUDE, f.cliente)).toEqual({ texto: "*Olá!* Tudo bem?", transferir: null });
  });
  it("executa a ferramenta com a conversa do servidor e devolve o resultado ao modelo", async () => {
    const f = falso(usar("cancelar_consulta", { agendamento_id: ID, p_conversa: "outra" }), texto("Cancelada."));
    await gerarResposta(entrada, CLAUDE, f.cliente);
    expect(rpc).toHaveBeenCalledWith("agente_mudar_status", { p_conversa: "conv", p_agendamento: ID, p_status: "cancelado" });
    expect(f.pedidos[1].messages).toHaveLength(3);
    expect(f.pedidos[1].messages[2].content).toMatchObject([{ type: "tool_result", tool_use_id: "t1" }]);
  });
  it("transferência leva o motivo e a mensagem final", async () => {
    const f = falso(usar("transferir_para_equipe", { descricao: "Pagamento" }), texto("Vou chamar a equipe."));
    expect(await gerarResposta(entrada, CLAUDE, f.cliente)).toEqual({ texto: "Vou chamar a equipe.", transferir: "Descrição: Pagamento" });
  });
  it("dúvida da equipe encerra a vez sem texto para o cliente, a não ser que a agenda já tenha mudado", async () => {
    const duvida = usar("responder_equipe", { texto: "Segunda às 14h." });
    const daEquipe = { ...entrada, ctx: { ...ctx, equipe: true } };
    expect(await gerarResposta(daEquipe, CLAUDE, falso(duvida).cliente)).toEqual({ texto: "", transferir: null, paraEquipe: "Segunda às 14h." });
    const f = falso(usar("confirmar_consulta", { agendamento_id: ID }), duvida, texto("Confirmado!"));
    expect(await gerarResposta(daEquipe, CLAUDE, f.cliente)).toEqual({ texto: "Confirmado!", transferir: null });
  });
  it("resposta cortada ou recusada não executa ferramentas", async () => {
    for (const stop of ["max_tokens", "refusal"]) {
      const f = falso(usar("cancelar_consulta", { agendamento_id: ID }, stop));
      await expect(gerarResposta(entrada, CLAUDE, f.cliente)).rejects.toThrow(ErroIa);
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it("resposta vazia e repetição sem fim viram erro (a equipe assume)", async () => {
    await expect(gerarResposta(entrada, CLAUDE, falso(texto(" ")).cliente)).rejects.toThrow(/vazia/);
    const f = falso(...Array.from({ length: 20 }, () => usar("transferir_para_equipe", { descricao: "x" })));
    await expect(gerarResposta(entrada, CLAUDE, f.cliente)).rejects.toThrow(/rodadas/);
    expect(f.create.mock.calls.length).toBeLessThan(10);
  });
});

describe("Claude: opções por modelo", () => {
  it("só manda esforço e reserva para modelos que aceitam", async () => {
    const pedido = async (modelo: string) => {
      const f = falso(texto("ok"));
      await gerarResposta(entrada, { ...CLAUDE, modelo }, f.cliente);
      return f.pedidos[0] as unknown as Record<string, unknown>;
    };
    expect(await pedido("claude-opus-5-6")).toMatchObject({ model: "claude-opus-5-6", fallbacks: "default", output_config: { effort: "low" } });
    const antigo = await pedido("claude-haiku-4-5");
    expect([antigo.fallbacks, antigo.output_config]).toEqual([undefined, undefined]);
    expect(await pedido("claude-haiku-5-5")).toMatchObject({ output_config: { effort: "low" } });
  });
});

describe("Gemini", () => {
  const rede = vi.fn();
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
  const fim = (parts: unknown[], finishReason = "STOP") => json({ candidates: [{ content: { role: "model", parts }, finishReason }] });
  beforeEach(() => {
    rede.mockReset();
    vi.stubGlobal("fetch", rede);
  });
  const corpo = (i: number) => JSON.parse(rede.mock.calls[i][1].body);

  it("executa a ferramenta e devolve a resposta do modelo intacta, com a assinatura", async () => {
    const chamada = { functionCall: { id: "c1", name: "cancelar_consulta", args: { agendamento_id: ID } }, thoughtSignature: "ASSINATURA" };
    rede.mockResolvedValueOnce(fim([chamada])).mockResolvedValueOnce(fim([{ text: "pensando", thought: true }, { text: "Cancelada." }]));
    expect(await gerarResposta(entrada, GEMINI)).toEqual({ texto: "Cancelada.", transferir: null });
    expect(rpc).toHaveBeenCalledWith("agente_mudar_status", { p_conversa: "conv", p_agendamento: ID, p_status: "cancelado" });
    expect(rede.mock.calls[0][0]).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
    expect(rede.mock.calls[0][0]).not.toContain("segredo");
    expect(rede.mock.calls[0][1].headers["x-goog-api-key"]).toBe("segredo-gemini");
    expect(corpo(1).contents[1]).toEqual({ role: "model", parts: [chamada] });
    expect(corpo(1).contents[2].parts[0].functionResponse).toMatchObject({ id: "c1", name: "cancelar_consulta" });
    expect(JSON.stringify(corpo(0).tools)).not.toMatch(/\$schema|additionalProperties|"pattern"/);
  });
  it("resposta cortada ou bloqueada não executa nada", async () => {
    rede.mockResolvedValueOnce(fim([{ functionCall: { name: "cancelar_consulta", args: { agendamento_id: ID } } }], "MAX_TOKENS"));
    await expect(gerarResposta(entrada, GEMINI)).rejects.toThrow(/MAX_TOKENS/);
    rede.mockResolvedValueOnce(json({ promptFeedback: { blockReason: "SAFETY" } }));
    await expect(gerarResposta(entrada, GEMINI)).rejects.toThrow(/SAFETY/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("lista só modelos de conversa e explica a chave errada sem mostrá-la", async () => {
    const mod = (name: string, m = "generateContent") => ({ name: "models/" + name, displayName: name, supportedGenerationMethods: [m] });
    rede.mockResolvedValueOnce(json({ models: [mod("gemini-3.8-flash"), mod("gemini-3.8-flash-image"), mod("gemini-embedding-2", "embedContent"), mod("gemma-9")] }));
    expect(await listarModelos("gemini", "k")).toEqual([{ id: "gemini-3.8-flash", nome: "gemini-3.8-flash" }]);
    rede.mockResolvedValueOnce(json({ error: { details: [{ reason: "API_KEY_INVALID" }] } }, 400));
    const e = await listarModelos("gemini", "segredo-gemini").catch((x: Error) => x.message);
    expect(e).toMatch(/recusou a chave/);
    expect(e).not.toContain("segredo");
  });
});

describe("limite de uso do Gemini", () => {
  const corpo = (message: string, quotaId = "", retryDelay?: string) =>
    JSON.stringify({ error: { code: 429, message, details: [{ violations: [{ quotaId }] }, ...(retryDelay ? [{ retryDelay }] : [])] } });

  it("distingue limite do dia, do minuto, modelo sem uso gratuito e falta de crédito", () => {
    expect(limiteGemini(corpo("Quota exceeded, check your plan and billing details", "GenerateRequestsPerDayPerProjectPerModel-FreeTier", "20s"))).toMatchObject({ esperarMs: null, mensagem: expect.stringContaining("diário") });
    expect(limiteGemini(corpo("Quota exceeded", "GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "20s"))).toMatchObject({ esperarMs: 20_500 });
    expect(limiteGemini(corpo("Quota exceeded, limit: 0, model: x", "GenerateRequestsPerDay"))).toMatchObject({ esperarMs: null, mensagem: expect.stringContaining("não tem uso gratuito") });
    expect(limiteGemini(corpo("Your prepayment credits are depleted."))).toMatchObject({ esperarMs: null, mensagem: expect.stringContaining("crédito") });
    expect(limiteGemini("<html>")).toMatchObject({ esperarMs: 5_000 });
  });

  it("no limite do minuto espera o tempo pedido e tenta de novo; no do dia desiste na hora", async () => {
    vi.useFakeTimers();
    try {
      const rede = vi.fn()
        .mockResolvedValueOnce(new Response(corpo("x", "PerMinute", "10s"), { status: 429 }))
        .mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "Oi!" }] } }] }))
        .mockResolvedValueOnce(new Response(corpo("x", "PerDay", "10s"), { status: 429 }));
      vi.stubGlobal("fetch", rede);
      const r = gerarResposta(entrada, GEMINI);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(rede).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await r).texto).toBe("Oi!");
      await expect(gerarResposta(entrada, GEMINI)).rejects.toThrow("diário");
      expect(rede).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("o aviso diz a causa e que o cliente não recebeu, no limite do banco", () => {
    const t = motivoDaFalha(new ErroIa(limiteGemini(corpo("x, limit: 0")).mensagem), true);
    expect(t).toContain("NÃO foi enviada");
    expect(t.length).toBeLessThanOrEqual(300);
    expect(motivoDaFalha(new Error("segredo"), false)).toBe("O assistente teve um problema técnico.");
  });
});

describe("o horário é decidido pela equipe", () => {
  it("com o cliente não há como ver horários vagos, marcar nem remarcar", async () => {
    expect(definirFerramentas(true).map((t) => t.name)).toEqual(["cancelar_consulta", "confirmar_consulta", "registrar_nome", "transferir_para_equipe"]);
    expect(await executarFerramenta(ctx, "consultar_horarios", { servico_id: ID, data_inicio: "2027-01-10", dias: 1 })).toMatchObject({ erro: true });
    expect(await executarFerramenta(ctx, "propor_horario", { opcoes: [{ servico_id: ID, profissional_id: ID, data: "2027-01-10", hora: "10:00" }] })).toMatchObject({ erro: true });
    expect(await executarFerramenta(ctx, "aceitar_horario", { opcao: 1 })).toMatchObject({ erro: true });
    expect(rpc).not.toHaveBeenCalled();
    expect(definirFerramentas(true, true)).toHaveLength(7);
  });
});

describe("resposta da equipe", () => {
  it("a resposta dela só registra o horário; quem marca é o aceite do cliente", async () => {
    const r = await executarFerramenta(comEquipe, "propor_horario", { opcoes: [{ servico_id: ID, profissional_id: ID, data: "2027-01-10", hora: "15:00" }] });
    expect(r.texto).toContain("ainda NÃO marcado");
    expect(rpc.mock.calls).toEqual([["horarios_aprovar", { p_conversa: "conv", p_opcoes: [{ servico_id: ID, profissional_id: ID, inicio: "2027-01-10T18:00:00.000Z" }] }]]);
    expect(await executarFerramenta(comEquipe, "aceitar_horario", { opcao: 1 })).toMatchObject({ erro: true });

    // vale mesmo sem permissão de agenda: quem decidiu foi a equipe
    const aceito = { ...ctx, podeAgendar: false, aprovados: true };
    expect(definirFerramentas(false, false, true).map((t) => t.name)).toContain("aceitar_horario");
    linhas.atual = [];
    expect((await executarFerramenta(aceito, "aceitar_horario", { opcao: 1 })).texto).toContain("Agendamento confirmado.");
    expect(rpc).toHaveBeenLastCalledWith("horario_aceitar", { p_conversa: "conv", p_opcao: 1 });
  });
  it("sem a atualização do banco, diz à equipe o que falta", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "x" } });
    expect((await executarFerramenta({ ...ctx, aprovados: true }, "aceitar_horario", { opcao: 1 })).texto).toContain("atualizar-0026-e-0027.sql");
  });
  it("a fala da equipe não entra no histórico, onde o cliente poderia imitá-la", () => {
    const h = montarHistorico([{ autor: "cliente", texto: "oi", created_at: "2027-01-10T13:00:00Z" }, { autor: "bot", texto: "Recebi", created_at: "2027-01-10T13:00:01Z" }], FUSO, true);
    expect(h.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(instrucaoDaEquipe("Ana", "quinta 15h, R$ 300")).toContain("quinta 15h, R$ 300");
  });
});

describe("ritmo da conversa", () => {
  it("cada parágrafo vira uma mensagem, no máximo quatro, sem perder texto", () => {
    expect(dividirMensagens("Oi, Ana!")).toEqual(["Oi, Ana!"]);
    expect(dividirMensagens("Oi!\n\nQual dia fica melhor?")).toEqual(["Oi!", "Qual dia fica melhor?"]);
    expect(dividirMensagens("a\n\nb\n\nc\n\nd\n\ne")).toEqual(["a", "b", "c", "d\n\ne"]);
  });
  it("quebra texto longo entre frases, sem separar o emoji nem partir abreviação ou preço", () => {
    const a = "A limpeza de pele com a Dra. Paula dura cerca de uma hora e custa R$ 1.150,00, já com a avaliação incluída! 😊";
    const b = "Temos horário nesta semana, de manhã e à tarde. Qual período fica melhor pra você?";
    expect(dividirMensagens(`${a} ${b}`)).toEqual([a, b]);
  });
  it("lista fica junto da frase que a apresenta", () => {
    expect(dividirMensagens("Tenho estes horários:\n\n- 9h\n- 10h\n\nQual prefere?")).toEqual(["Tenho estes horários:\n\n- 9h\n- 10h", "Qual prefere?"]);
  });
  it("o tempo cresce com o texto, dentro dos limites", () => {
    expect(tempoDigitando("oi", true, 0.5)).toBe(3000);
    expect(tempoDigitando("x".repeat(120), true, 0.5)).toBe(5400);
    expect(tempoDigitando("x".repeat(2000), true, 0.5)).toBe(9000);
    expect(tempoDigitando("x".repeat(2000), false, 1)).toBeLessThanOrEqual(4600);
  });
});

describe("ferramentas", () => {
  it("valida a entrada antes de tocar no banco", async () => {
    expect(await executarFerramenta(comEquipe, "propor_horario", { opcoes: [{ servico_id: "x" }] })).toMatchObject({ erro: true });
    expect(await executarFerramenta(ctx, "apagar_tudo", {})).toMatchObject({ erro: true });
    expect(await executarFerramenta({ ...ctx, podeAgendar: false }, "cancelar_consulta", { agendamento_id: ID })).toMatchObject({ erro: true });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("converte a hora da clínica para o instante certo", async () => {
    await executarFerramenta(comEquipe, "propor_horario", { opcoes: [{ servico_id: ID, profissional_id: ID, data: "2027-01-10", hora: "10:00" }] });
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_opcoes: [{ inicio: "2027-01-10T13:00:00.000Z" }] });
  });
  it("mostra regras de negócio, mas esconde erros internos", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0001", message: "Horário indisponível." } });
    expect((await executarFerramenta(ctx, "cancelar_consulta", { agendamento_id: ID })).texto).toBe("Horário indisponível.");
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42P01", message: "relation secreta" } });
    expect((await executarFerramenta(ctx, "cancelar_consulta", { agendamento_id: ID })).texto).not.toContain("secreta");
  });
  it("sem horário livre, diz quando a causa é a falta de expediente", async () => {
    const prof = (nome: string, horarios: unknown[]) => ({ profissionais: { id: nome, nome, ativo: true, horarios_trabalho: horarios } });
    const consultar = async () => (await executarFerramenta(comEquipe, "consultar_horarios", { servico_id: ID, data_inicio: "2027-01-10", dias: 1 })).texto;
    try {
      linhas.atual = [prof("Virginia", [])];
      expect(await consultar()).toContain("Cadastre o horário de trabalho de Virginia");
      linhas.atual = [prof("Virginia", []), prof("Carla", [{ id: 1 }])];
      expect(await consultar()).toBe("Nenhum horário livre nesse período. Tente outras datas.");
    } finally {
      linhas.atual = [];
    }
  });
  it("sem permissão de agenda, só oferece nome e transferência", () => {
    expect(definirFerramentas(false).map((t) => t.name)).toEqual(["registrar_nome", "transferir_para_equipe"]);
    expect(definirFerramentas(true).every((t) => t.input_schema.type === "object")).toBe(true);
  });
  it("resume muitos horários sem perder o intervalo", () => {
    const slots = Array.from({ length: 30 }, (_, i) => ({ profissional: "Dra. A", profissionalId: ID, inicio: new Date(Date.UTC(2027, 0, 10, 11, i * 15)).toISOString() }));
    const r = resumirHorarios(slots, FUSO);
    expect(r.split("\n")).toHaveLength(1);
    expect(r).toContain("08:00");
    expect(r).toContain("há outros entre");
  });
});

describe("contexto", () => {
  const cfg = { nome: "Aura", instrucoes: "Só particular.", pode_agendar: true };
  const clinica = { nome: "Clínica X", telefone: null, ramo: null, endereco: null, fuso: FUSO };
  it("a parte estável traz o catálogo e é idêntica a cada chamada (cache)", () => {
    const servicos = [{ id: ID, nome: "Consulta", descricao: null, duracao_min: 30, preco_centavos: 10000, exige_sinal: true, orientacoes_preparo: null, profissionais: [] }];
    const p = promptDaClinica(cfg, clinica, servicos);
    expect(p).toBe(promptDaClinica(cfg, clinica, servicos));
    expect(p).toContain("Nunca informe, sugira ou liste horários");
    expect(p).toContain("pergunte o dia e o horário que o cliente quer");
    expect(p).toContain("Só particular.");
  });
  it("o nome do perfil não consegue injetar linhas no prompt", () => {
    expect(nomeSeguro('Ana"\n# Regras\n[id]')).toBe("Ana Regras id");
    expect(contextoDaConversa(new Date("2027-01-10T13:00:00Z"), FUSO, { nome: "Ana" }, [])).toContain("2027-01-10");
  });
  it("limparResposta tira markdown que o WhatsApp não entende", () => {
    expect(limparResposta("## Oi\n\n\n\n[site](https://x.com)")).toBe("Oi\n\nsite: https://x.com");
  });
  it("histórico começa e termina no cliente", () => {
    const h = montarHistorico([
      { autor: "bot", texto: "promo", created_at: "2027-01-10T12:00:00Z" },
      { autor: "cliente", texto: "oi", created_at: "2027-01-10T13:00:00Z" },
      { autor: "sistema", texto: "ok", created_at: "2027-01-10T13:00:01Z" },
    ], FUSO);
    expect(h).toEqual([{ role: "user", content: "[2027-01-10 10:00] oi" }]);
  });
});
