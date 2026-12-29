import { beforeEach, describe, expect, it, vi } from "vitest";

const e = vi.hoisted(() => ({ arquivos: new Map<string, Buffer>(), bucket: false, linhas: [{ id: "m" }] as { id: string }[], baixar: vi.fn(), perfil: { papel: "atendente" } as { papel: string } | null, linha: null as unknown }));
vi.mock("@/modules/whatsapp/conexao", () => ({ baixarDoWhatsapp: e.baixar }));
vi.mock("@/lib/auth/sessao", () => ({ obterPerfil: async () => e.perfil }));
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: e.linha }) }) }) }) }) }));
vi.mock("@/lib/supabase/admin", () => ({
  criarClienteAdmin: () => ({
    from: () => ({ update: () => ({ eq: () => ({ select: async () => ({ data: e.linhas, error: null }) }) }) }),
    storage: {
      createBucket: async (_n: string, o: { public: boolean }) => ((e.bucket = !o.public), { error: null }),
      from: () => ({
        upload: async (p: string, d: Buffer) => (e.bucket ? (e.arquivos.set(p, d), { error: null }) : { error: { message: "Bucket not found" } }),
        download: async (p: string) => ({ data: new Blob([new Uint8Array(e.arquivos.get(p)!)]), error: null }),
        remove: async (ps: string[]) => (ps.forEach((p) => e.arquivos.delete(p)), { error: null }),
      }),
    },
  }),
}));

import { GET } from "@/app/api/midia/[id]/route";
import { cifrarRef, obterArquivo } from "@/modules/conversas/midia";

const ID = "3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f";
const nova = () => ({ id: "m", clinica_id: "cl", conversa_id: "cv", midia_mime: "audio/ogg", midia_caminho: null as string | null, midia_ref_cifrada: cifrarRef({ mime: "audio/ogg", tamanho: 1, ref: { key: { id: "x" }, message: { audioMessage: { mediaKey: new Uint8Array([1, 2]) } } } }) });
const abrir = (range?: string) => GET(new Request("http://x", { headers: range ? { range } : {} }), { params: Promise.resolve({ id: ID }) });

beforeEach(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  e.arquivos.clear();
  e.bucket = false;
  e.linhas = [{ id: "m" }];
  e.perfil = { papel: "atendente" };
  e.baixar.mockReset().mockResolvedValue(Buffer.from("conteudo-do-audio"));
});

describe("arquivos das conversas", () => {
  it("baixa uma vez, cria o bucket privado, guarda cifrado e lê de volta", async () => {
    const [a, b] = await Promise.all([obterArquivo(nova()), obterArquivo(nova())]);
    expect([a.toString(), b.toString(), e.baixar.mock.calls.length]).toEqual(["conteudo-do-audio", "conteudo-do-audio", 1]);
    expect([...(e.baixar.mock.calls[0][1].message.audioMessage.mediaKey as Uint8Array)]).toEqual([1, 2]);
    expect(e.arquivos.get("cl/cv/m")!.toString("latin1")).not.toContain("conteudo");
    expect((await obterArquivo({ ...nova(), midia_caminho: "cl/cv/m" })).toString()).toBe("conteudo-do-audio");
    expect(e.baixar).toHaveBeenCalledTimes(1);
  });
  it("se a mensagem foi apagada durante o download, não sobra cópia", async () => {
    e.linhas = [];
    await obterArquivo(nova());
    expect(e.arquivos.size).toBe(0);
  });
  it("rota: exige papel, atende por partes e avisa quando não há arquivo", async () => {
    e.linha = nova();
    const parte = await abrir("bytes=0-3");
    expect([parte.status, await parte.text(), parte.headers.get("content-range")]).toEqual([206, "cont", "bytes 0-3/17"]);
    expect((await abrir()).headers.get("content-type")).toBe("audio/ogg");
    expect((await abrir("bytes=99-")).status).toBe(416);
    e.baixar.mockRejectedValue(new Error("fora"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await abrir()).status).toBe(502);
    e.perfil = { papel: "financeiro" };
    expect((await abrir()).status).toBe(403);
  });
});
