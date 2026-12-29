import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), rpcAdmin: vi.fn(async () => ({})), guardar: vi.fn(), arquivo: vi.fn(), texto: vi.fn(), perfil: null as unknown }));
vi.mock("@/lib/auth/sessao", () => ({ obterPerfil: async () => m.perfil }));
vi.mock("@/lib/crypto/aesgcm", () => ({ cifrar: (t: string) => "c:" + t }));
vi.mock("@/lib/supabase/admin", () => ({ criarClienteAdmin: () => ({ rpc: m.rpcAdmin }) }));
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => ({ rpc: m.rpc, from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { jid: "1@lid", clientes: { telefone_e164: "+55" } }, error: null }) }) }) }) }) }));
vi.mock("@/modules/conversas/midia", () => ({ guardarEnviado: m.guardar }));
vi.mock("@/modules/whatsapp/conexao", () => ({ ErroWhatsapp: class extends Error {}, enviarArquivo: m.arquivo, enviarTexto: m.texto }));

import { POST } from "@/app/api/conversas/[id]/arquivo/route";
import { nomePdf, reconhecer } from "@/modules/conversas/arquivo";
import { ErroWhatsapp } from "@/modules/whatsapp/conexao";

const ID = "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f";
const enche = (inicio: number[] | string) => Buffer.concat([Buffer.from(inicio as string, "latin1"), Buffer.alloc(40)]);
const PDF = enche("%PDF-1.7");
const MP3 = enche("ID3");
const JPG = enche("\xff\xd8\xff\xe0");
const postar = (dados: Buffer, nome: string, legenda = "", origem = "http://x") => {
  const f = new FormData();
  f.set("arquivo", new File([new Uint8Array(dados)], nome));
  f.set("legenda", legenda);
  return POST(new Request("http://x/", { method: "POST", body: f, headers: { origin: origem, host: "x" } }), { params: Promise.resolve({ id: ID }) });
};

beforeEach(() => {
  vi.clearAllMocks();
  m.perfil = { papel: "atendente", nome: "Ana", clinicaId: "cl" };
  m.rpc.mockResolvedValue({ data: "msg", error: null });
  m.arquivo.mockReset().mockResolvedValue("WA1");
});

describe("reconhecer", () => {
  it("vale o conteúdo, não o nome", () => {
    expect(reconhecer(JPG, "")).toMatchObject({ mime: "image/jpeg" });
    expect(reconhecer(PDF, "image/png")).toMatchObject({ classe: "documento" });
    expect(reconhecer(MP3, "")).toMatchObject({ mime: "audio/mpeg" });
    expect(reconhecer(enche("\xff\xf1"), "")).toMatchObject({ mime: "audio/aac" });
    expect(reconhecer(enche("OggS....OpusHead"), "")).toMatchObject({ voz: true });
    expect(reconhecer(enche("\0\0\0\x20ftypisom"), "video/mp4")).toBeNull();
    expect(reconhecer(enche("\0\0\0\x20ftypM4A "), "")).toMatchObject({ mime: "audio/mp4" });
    expect(reconhecer(enche("<html><script>"), "application/pdf")).toBeNull();
    expect(nomePdf("C:\\x\\exame\n.PDF")).toBe("exame.pdf");
  });
});

describe("envio de arquivo", () => {
  it("PDF com legenda leva o nome de quem envia e fica guardado", async () => {
    expect((await postar(PDF, "exame.pdf", "segue")).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith("conversa_responder", { p_id: ID, p_texto_cifrado: "c:[documento] exame.pdf\nsegue" });
    expect(m.guardar.mock.calls[0][1]).toBe("application/pdf");
    expect(m.arquivo.mock.calls[0].slice(0, 3)).toMatchObject(["cl", "1@lid", { nome: "exame.pdf", legenda: "*Ana:*\nsegue" }]);
    expect(m.rpcAdmin).toHaveBeenCalledWith("mensagem_marcar", { p_id: "msg", p_ok: true, p_provedor_id: "WA1" });
  });
  it("imagem sem legenda leva só o nome; áudio manda o nome antes", async () => {
    await postar(JPG, "a.jpg");
    expect(m.arquivo.mock.calls[0][2].legenda).toBe("*Ana:*");
    expect(m.texto).not.toHaveBeenCalled();
    await postar(MP3, "a.mp3");
    expect(m.texto.mock.calls[0][2]).toContain("*Ana:*");
  });
  it("recusa outra origem, papel sem acesso e formato não aceito, sem enviar nada", async () => {
    expect((await postar(PDF, "a.pdf", "", "http://outro")).status).toBe(403);
    expect((await postar(enche("MZ"), "a.pdf")).status).toBe(415);
    m.perfil = { papel: "financeiro" };
    expect((await postar(PDF, "a.pdf")).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.arquivo).not.toHaveBeenCalled();
  });
  it("falha do WhatsApp fica registrada na mensagem", async () => {
    m.arquivo.mockRejectedValue(new ErroWhatsapp("WhatsApp desconectado."));
    const r = await postar(PDF, "a.pdf");
    expect([r.status, (await r.json()).erro]).toEqual([502, "WhatsApp desconectado."]);
    expect(m.rpcAdmin).toHaveBeenCalledWith("mensagem_marcar", { p_id: "msg", p_ok: false, p_erro: "WhatsApp desconectado." });
  });
});
