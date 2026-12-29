import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ linha: {} as Record<string, unknown>, erroLeitura: null as unknown, gravar: vi.fn(), rpc: vi.fn(), editar: vi.fn(), apagar: vi.fn(), reagir: vi.fn(), texto: vi.fn(), arquivo: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/sessao", () => ({ exigirPerfilAcao: async () => ({ id: "ana", nome: "Ana", clinicaId: "cl" }) }));
vi.mock("@/lib/crypto/aesgcm", () => ({ cifrar: (t: string) => "c:" + t, decifrar: (t: string) => t.slice(2) }));
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: m.linha, error: m.erroLeitura }) }) }) }) }) }));
vi.mock("@/lib/supabase/admin", () => ({ criarClienteAdmin: () => ({ rpc: m.rpc, from: () => ({ update: (v: unknown) => ({ eq: () => ({ eq: async () => (m.gravar(v), { error: null }) }) }) }) }) }));
vi.mock("@/modules/conversas/envio", () => ({ enviarTextoDaEquipe: m.texto, enviarArquivoDaEquipe: m.arquivo }));
vi.mock("@/modules/conversas/midia", () => ({ COLUNAS_MIDIA: "id", obterArquivo: async () => Buffer.concat([Buffer.from("%PDF-1.7"), Buffer.alloc(20)]) }));
vi.mock("@/modules/whatsapp/conexao", () => ({ ErroWhatsapp: class extends Error {}, editarNoWhatsapp: m.editar, apagarNoWhatsapp: m.apagar, reagirNoWhatsapp: m.reagir }));

import { receberEntrega, receberMudanca, receberReacao } from "@/modules/conversas/eventos";
import { apagarMensagem, editarMensagem, encaminharMensagem, reagirMensagem } from "@/modules/conversas/mensagens";
import { podeApagarParaTodos, podeEditar, podeEncaminhar, type MensagemRegra } from "@/modules/conversas/regras";
import { ErroWhatsapp } from "@/modules/whatsapp/conexao";

const ID = "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f";
const base = { autor: "usuario", autor_id: "ana", tipo: "texto", status: "enviada", provedor_id: "W1", provedor_extras: [] as string[] | null, apagada_em: null, midia_mime: null as string | null };
const atras = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const linha = (o: object = {}) => ({ ...base, id: ID, created_at: atras(1), texto_cifrado: "c:oi", conversas: { jid: "1@lid", clientes: { telefone_e164: "+55" } }, ...o });

beforeEach(() => {
  vi.clearAllMocks();
  m.linha = linha();
  m.erroLeitura = null;
  for (const f of [m.editar, m.apagar, m.reagir]) f.mockReset().mockResolvedValue(undefined);
  m.texto.mockResolvedValue({ ok: true });
  m.arquivo.mockResolvedValue({ ok: true });
  m.rpc.mockResolvedValue({ data: true, error: null });
});

describe("regras", () => {
  const r = (o: object) => linha(o) as unknown as MensagemRegra;
  it("edita só quem escreveu, dentro do prazo", () => {
    expect(podeEditar(r({}), "ana")).toBe(true);
    expect(podeEditar(r({}), "bia")).toBe(false);
    expect(podeEditar(r({ created_at: atras(15) }), "ana")).toBe(false);
    expect(podeEditar(r({ autor: "cliente" }), "ana")).toBe(false);
    expect(podeEditar(r({ tipo: "midia" }), "ana")).toBe(false);
  });
  it("para todos: só o que é da clínica, recente e com todos os ids conhecidos", () => {
    expect(podeApagarParaTodos(r({}))).toBe(true);
    expect(podeApagarParaTodos(r({ autor: "cliente" }))).toBe(false);
    expect(podeApagarParaTodos(r({ created_at: atras(49 * 60) }))).toBe(false);
    expect(podeApagarParaTodos(r({ provedor_extras: null }))).toBe(true);
    expect(podeApagarParaTodos(r({ autor: "bot", provedor_extras: null }))).toBe(false);
    expect(podeApagarParaTodos(r({ midia_mime: "audio/ogg", provedor_extras: null }))).toBe(false);
  });
  it("vídeo e figurinha não são encaminháveis", () => {
    expect(podeEncaminhar(r({ tipo: "midia" }))).toBe(false);
    expect(podeEncaminhar(r({ tipo: "midia", midia_mime: "application/pdf" }))).toBe(true);
  });
});

describe("ações", () => {
  it("editar reenvia com o nome e grava depois", async () => {
    expect(await editarMensagem(ID, " novo ")).toEqual({ ok: true });
    expect(m.editar).toHaveBeenCalledWith("cl", "1@lid", "W1", "*Ana:*\nnovo");
    expect(m.gravar.mock.calls[0][0]).toMatchObject({ texto_cifrado: "c:novo" });
  });
  it("apagar para todos remove todas as partes; só no sistema não toca no WhatsApp", async () => {
    m.linha = linha({ autor: "bot", provedor_extras: ["W2", "W3"] });
    await apagarMensagem(ID, true);
    expect(m.apagar).toHaveBeenCalledWith("cl", "1@lid", ["W1", "W2", "W3"]);
    expect(m.gravar.mock.calls[0][0]).toMatchObject({ texto_cifrado: "c:" });
    m.apagar.mockClear();
    await apagarMensagem(ID, false);
    expect(m.apagar).not.toHaveBeenCalled();
    expect(Object.keys(m.gravar.mock.calls[1][0])).toEqual(["oculta_em"]);
  });
  it("se o WhatsApp recusar, o banco não muda", async () => {
    for (const f of [m.editar, m.apagar, m.reagir]) f.mockRejectedValue(new ErroWhatsapp("WhatsApp desconectado."));
    for (const r of [await editarMensagem(ID, "x"), await apagarMensagem(ID, true), await reagirMensagem(ID, "👍")]) expect(r).toEqual({ ok: false, erro: "WhatsApp desconectado." });
    expect(m.gravar).not.toHaveBeenCalled();
  });
  it("sem a migration 0024 nada é enviado e o aviso é claro", async () => {
    m.erroLeitura = { message: "column mensagens.provedor_extras does not exist" };
    expect((await apagarMensagem(ID, true)).erro).toMatch(/0024/);
    expect(m.apagar).not.toHaveBeenCalled();
  });
  it("encaminha texto e PDF com nome e legenda; recusa mais de 5 e avisa falha parcial", async () => {
    const outra = ID.replace("3f", "4f");
    expect(await encaminharMensagem(ID, [ID, ID, outra])).toEqual({ ok: true });
    expect(m.texto.mock.calls.map((x) => x.slice(1))).toEqual([[ID, "oi", { encaminhada: true }], [outra, "oi", { encaminhada: true }]]);
    m.linha = linha({ tipo: "midia", midia_mime: "application/pdf", texto_cifrado: "c:[documento] exame.pdf\nsegue" });
    await encaminharMensagem(ID, [ID]);
    expect(m.arquivo.mock.calls[0][2]).toMatchObject({ nome: "exame.pdf", legenda: "segue" });
    expect((await encaminharMensagem(ID, Array.from({ length: 6 }, (_, i) => ID.replace("3f", `a${i}`)))).ok).toBe(false);
    m.linha = linha();
    m.texto.mockResolvedValueOnce({ ok: false, erro: "x" });
    expect((await encaminharMensagem(ID, [ID, outra])).erro).toMatch(/1 conversa não recebeu/);
  });
});

describe("o que chega do WhatsApp", () => {
  const chave = { id: "W1", remoteJid: "5511911110001@s.whatsapp.net", fromMe: false };
  const lid = async () => null;
  it("edição e exclusão do cliente; edição feita no celular perde o nome da primeira linha", async () => {
    await receberMudanca("cl", { key: chave, update: { message: { editedMessage: { message: { conversation: "corrigido" } } } } }, lid);
    await receberMudanca("cl", { key: { ...chave, fromMe: true }, update: { message: { editedMessage: { message: { conversation: "*Ana:*\noi" } } } } }, lid);
    await receberMudanca("cl", { key: chave, update: { message: null, messageStubType: 1 } }, lid);
    expect(m.rpc.mock.calls.map((x) => [x[1].p_tipo, x[1].p_valor, x[1].p_celular])).toEqual([["edicao", "c:corrigido", false], ["edicao", "c:oi", true], ["apagada", "c:", false]]);
  });
  it("a reação usa o endereço de quem reagiu; entrega ignora o que não é nosso", async () => {
    await receberReacao("cl", { key: { id: "W1", remoteJid: "999@s.whatsapp.net", fromMe: true }, reaction: { text: "👍", key: chave } }, lid);
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_jids: [chave.remoteJid], p_celular: false, p_valor: "👍" });
    m.rpc.mockClear();
    await receberEntrega("cl", { key: chave, update: { status: 4 } });
    expect(m.rpc).not.toHaveBeenCalled();
    await receberEntrega("cl", { key: { ...chave, fromMe: true }, update: { status: 4 } });
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_tipo: "entrega", p_valor: "2" });
  });
});
