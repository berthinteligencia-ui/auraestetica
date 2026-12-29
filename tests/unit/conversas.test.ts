import type { WAMessage } from "baileys";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), enviar: vi.fn(async () => "OUT1"), processar: vi.fn(async () => {}), ia: { ligada: true }, volta: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ criarClienteAdmin: () => ({
  rpc: m.rpc,
  from: (tabela: string) => ({ update: (v: unknown) => ({ eq: (_: string, id: string) => ({ eq: async (coluna: string, valor: string) => (m.volta(tabela, v, id, coluna, valor), { error: null }) }) }) }),
}) }));
vi.mock("@/lib/crypto/aesgcm", () => ({ cifrar: (t: string) => `c:${t}`, decifrar: (t: string) => t.slice(2) }));
vi.mock("@/modules/whatsapp/conexao", () => ({ enviarTexto: m.enviar }));
const guardar = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/modules/conversas/midia", () => ({ guardarMidia: guardar, cifrarRef: () => "c:ref" }));
const equipe = vi.hoisted(() => ({ tratar: vi.fn(async () => false) }));
vi.mock("@/modules/alertas/resposta", () => ({ tratarRespostaDaEquipe: equipe.tratar }));
vi.mock("@/modules/agente/runner", () => ({ processarConversa: m.processar }));
vi.mock("@/modules/agente/dados", () => ({ iaDaClinica: async () => (m.ia.ligada ? {} : null) }));

import { comEtiqueta } from "@/modules/conversas/etiqueta";
import { ImportadorHistorico, MAX_CONVERSAS } from "@/modules/conversas/historico";
import { receberMensagem } from "@/modules/conversas/entrada";
import { extrairMensagem, ordenarVariantes } from "@/modules/conversas/extrair";

const agora = () => Math.floor(Date.now() / 1000);
const msg = (message: WAMessage["message"], key: Partial<WAMessage["key"]> = {}, extra: Partial<WAMessage> = {}) =>
  ({ key: { id: "A1", remoteJid: "5511911110001@s.whatsapp.net", fromMe: false, ...key }, message, messageTimestamp: agora(), pushName: "Ana", ...extra }) as WAMessage;
const semLid = async () => null;

describe("comEtiqueta", () => {
  it("põe o nome em negrito antes do texto e não quebra a formatação", () => {
    expect(comEtiqueta("Ana Administradora", "tudo bem")).toBe("*Ana Administradora:*\ntudo bem");
    expect(comEtiqueta(" Ana*\nX ", "oi")).toBe("*Ana X:*\noi");
    expect(comEtiqueta("", "oi")).toBe("oi");
  });
});

describe("extrairMensagem", () => {
  it("texto simples, texto com link e mídia com legenda", async () => {
    expect(await extrairMensagem(msg({ conversation: " oi " }), semLid)).toMatchObject({ telefone: "5511911110001", texto: "oi", tipo: "texto", doCelular: false, nome: "Ana" });
    expect(await extrairMensagem(msg({ extendedTextMessage: { text: "veja" } }), semLid)).toMatchObject({ texto: "veja" });
    expect(await extrairMensagem(msg({ imageMessage: { caption: "exame" } }), semLid)).toMatchObject({ tipo: "midia", texto: "[imagem] exame" });
    expect(await extrairMensagem(msg({ ephemeralMessage: { message: { conversation: "temporária" } } }), semLid)).toMatchObject({ texto: "temporária" });
  });
  it("ignora grupos, status, reações e mensagens vazias", async () => {
    expect(await extrairMensagem(msg({ conversation: "x" }, { remoteJid: "123-456@g.us" }), semLid)).toBeNull();
    expect(await extrairMensagem(msg({ conversation: "x" }, { remoteJid: "status@broadcast" }), semLid)).toBeNull();
    expect(await extrairMensagem(msg({ reactionMessage: { text: "👍" } }), semLid)).toBeNull();
    expect(await extrairMensagem(msg(null), semLid)).toBeNull();
  });
  it("número escondido (LID): usa o endereço alternativo ou a correspondência conhecida", async () => {
    const lid = { remoteJid: "777@lid" };
    expect(await extrairMensagem(msg({ conversation: "x" }, { ...lid, remoteJidAlt: "5511922220002@s.whatsapp.net" }), semLid)).toMatchObject({ jid: "777@lid", telefone: "5511922220002" });
    expect(await extrairMensagem(msg({ conversation: "x" }, lid), async () => "5511933330003:0@s.whatsapp.net")).toMatchObject({ telefone: "5511933330003" });
    expect(await extrairMensagem(msg({ conversation: "x" }, lid), async () => { throw new Error("x"); })).toMatchObject({ telefone: null });
  });
  it("imagem, áudio e PDF levam o necessário para baixar; o resto não", async () => {
    const arq = { mediaKey: new Uint8Array([1]), directPath: "/v/x", url: "https://outro.site/x", fileLength: 2048 };
    const midia = async (message: WAMessage["message"]) => (await extrairMensagem(msg(message), semLid))?.midia ?? null;
    expect(await midia({ audioMessage: { ...arq, mimetype: "audio/ogg; codecs=opus" } })).toMatchObject({ mime: "audio/ogg", tamanho: 2048, ref: { key: { id: "A1" }, message: { audioMessage: { url: "", directPath: "/v/x" } } } });
    expect(await midia({ documentWithCaptionMessage: { message: { documentMessage: { ...arq, mimetype: "application/pdf", fileName: "exame.pdf" } } } })).toMatchObject({ mime: "application/pdf" });
    expect(await midia({ imageMessage: { ...arq, mimetype: "image/svg+xml" } })).toBeNull();
    expect(await midia({ documentMessage: { ...arq, mimetype: "text/html" } })).toBeNull();
    expect(await midia({ imageMessage: { ...arq, mimetype: "image/jpeg", directPath: "@outro.site/x" } })).toBeNull();
    expect(await midia({ viewOnceMessageV2: { message: { imageMessage: { ...arq, mimetype: "image/jpeg" } } } })).toBeNull();
  });
  it("cadastro novo usa o celular com o 9º dígito", () => {
    expect(ordenarVariantes(["+551111110001", "+5511911110001"])[0]).toBe("+5511911110001");
  });
});

describe("ImportadorHistorico", () => {
  const em = (id: string, t: number, jid: string) => msg({ conversation: "1" }, { id, remoteJid: jid }, { messageTimestamp: t });
  const imports = () => m.rpc.mock.calls.filter((x) => x[0] === "conversa_importar").map((x) => x[1]);
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    m.rpc.mockImplementation(async () => ({ data: 1, error: null }));
  });

  it("agrupa por pessoa, em ordem, resolve LID, ignora o próprio número e não aciona nada", async () => {
    const h = new ImportadorHistorico("cl", () => "5511000000000");
    await h.receber(
      {
        messages: [em("b", 200, "5511911110001@s.whatsapp.net"), em("a", 100, "5511911110001@s.whatsapp.net"), em("c", 100, "777@lid"), em("eu", 900, "5511000000000@s.whatsapp.net")],
        contacts: [{ id: "777@lid", name: "Bia" }],
        lidPnMappings: [{ lid: "777@lid", pn: "5511922220002@s.whatsapp.net" }],
      },
      semLid,
    );
    await h.gravar();
    expect(imports()).toHaveLength(2);
    expect(imports()[0].p_mensagens.map((x: { id: string }) => x.id)).toEqual(["a", "b"]);
    expect(imports()[1]).toMatchObject({ p_jid: "777@lid", p_nome: "Bia" });
    expect(imports()[1].p_telefones[0]).toBe("+5511922220002");
    expect(m.enviar).not.toHaveBeenCalled();
    expect(m.processar).not.toHaveBeenCalled();
  });

  it("guarda só as 30 conversas mais recentes, mesmo espalhadas em vários pacotes", async () => {
    const jid = (i: number) => `55119${String(10000000 + i)}@s.whatsapp.net`;
    const h = new ImportadorHistorico("cl", () => null);
    for (const parte of [[0, 25], [25, 50]]) await h.receber({ messages: Array.from({ length: parte[1] - parte[0] }, (_, k) => em(`m${parte[0] + k}`, 1000 + parte[0] + k, jid(parte[0] + k))), contacts: [] }, semLid);
    await h.gravar();
    expect(MAX_CONVERSAS).toBe(30);
    expect(imports().map((x) => x.p_jid).sort()).toEqual(Array.from({ length: 30 }, (_, i) => jid(20 + i)).sort());
    // pacote seguinte: completa uma conversa mantida e ignora uma descartada
    m.rpc.mockClear();
    await h.receber({ messages: [em("x", 500, jid(49)), em("y", 500, jid(0))], contacts: [] }, semLid);
    await h.gravar();
    expect(imports().map((x) => x.p_jid)).toEqual([jid(49)]);
  });
});

describe("receberMensagem", () => {
  let respostas: Record<string, unknown>;
  const chamadas = () => m.rpc.mock.calls.map((x) => x[0] as string);
  beforeEach(() => {
    vi.clearAllMocks();
    m.ia.ligada = true;
    respostas = {
      conversa_receber: [{ conversa_id: "conv", nova: true }],
      conversa_bot_agendar: false,
      lembretes_processar_resposta: [{ resultado: "sem_lembrete", inicio: null, fuso: null }],
      registrar_optout_marketing: 1,
    };
    m.rpc.mockImplementation(async (fn: string) => ({ data: respostas[fn] ?? null, error: null }));
  });

  it("resposta da equipe a um aviso não vira conversa de cliente", async () => {
    equipe.tratar.mockResolvedValueOnce(true);
    await receberMensagem("cl", msg({ conversation: "quinta 15h" }), semLid);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("mensagem comum: grava cifrada e entra na fila do assistente", async () => {
    await receberMensagem("cl", msg({ conversation: "quero marcar" }), semLid);
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_clinica: "cl", p_texto_cifrado: "c:quero marcar", p_do_celular: false });
    expect(chamadas()).toEqual(["conversa_receber", "conversa_bot_agendar"]);
    expect(m.volta).toHaveBeenCalledWith("conversas", { modo: "bot", responsavel_id: null }, "conv", "modo", "humano");
    expect(m.enviar).not.toHaveBeenCalled();
  });
  it("reentrega é ignorada por completo", async () => {
    respostas.conversa_receber = [{ conversa_id: "conv", nova: false }];
    await receberMensagem("cl", msg({ conversation: "1" }), semLid);
    expect(chamadas()).toEqual(["conversa_receber"]);
  });
  it("resposta a lembrete é tratada por regra e não chega à IA", async () => {
    respostas.lembretes_processar_resposta = [{ resultado: "confirmado", inicio: "2027-01-10T13:00:00Z", fuso: "America/Sao_Paulo" }];
    await receberMensagem("cl", msg({ conversation: "1" }), semLid);
    expect(m.enviar).toHaveBeenCalledTimes(1);
    expect(chamadas()).toContain("conversa_registrar_sistema");
    expect(chamadas()).not.toContain("conversa_bot_agendar");
  });
  it("\"sim\" sem lembrete aguardando (pergunta do assistente) segue para a IA", async () => {
    await receberMensagem("cl", msg({ conversation: "sim" }), semLid);
    expect(chamadas()).toEqual(["conversa_receber", "lembretes_processar_resposta", "conversa_bot_agendar"]);
    expect(m.enviar).not.toHaveBeenCalled();
  });
  it("SAIR descadastra e responde, sem IA", async () => {
    await receberMensagem("cl", msg({ conversation: "SAIR" }), semLid);
    expect(chamadas()).toContain("registrar_optout_marketing");
    expect(chamadas()).not.toContain("conversa_bot_agendar");
  });
  it("mensagem do celular, antiga ou sem chave da IA não aciona o assistente", async () => {
    await receberMensagem("cl", msg({ conversation: "oi" }, { fromMe: true }), semLid);
    await receberMensagem("cl", msg({ conversation: "oi" }, {}, { messageTimestamp: agora() - 7200 }), semLid);
    m.ia.ligada = false;
    await receberMensagem("cl", msg({ conversation: "oi" }), semLid);
    expect(chamadas()).not.toContain("conversa_bot_agendar");
  });
  it("falha ao gravar na caixa de entrada não perde a resposta ao lembrete", async () => {
    respostas.lembretes_processar_resposta = [{ resultado: "confirmado", inicio: "2027-01-10T13:00:00Z", fuso: "America/Sao_Paulo" }];
    m.rpc.mockImplementation(async (fn: string) => (fn === "conversa_receber" ? { data: null, error: { message: "fora do ar" } } : { data: respostas[fn], error: null }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await receberMensagem("cl", msg({ conversation: "1" }), semLid);
    expect(chamadas()).toContain("lembretes_processar_resposta");
  });
});
