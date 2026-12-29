import { beforeEach, describe, expect, it, vi } from "vitest";

const e = vi.hoisted(() => ({ arquivos: new Map<string, Buffer>(), fila: [] as { caminho: string; created_at: string }[], enviar: vi.fn(async () => ({ ok: true })), linha: null as unknown }));
const CL = "11111111-1111-4111-8111-111111111111";
const CV = "22222222-2222-4222-8222-222222222222";
vi.mock("@/lib/auth/sessao", () => ({ obterPerfil: async () => ({ papel: "atendente", nome: "Ana", clinicaId: CL }) }));
vi.mock("@/modules/conversas/envio", () => ({ enviarArquivoDaEquipe: e.enviar }));
vi.mock("@/modules/conversas/citavel", () => ({ citavel: async () => undefined }));
vi.mock("@/modules/whatsapp/conexao", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: e.linha }) }) }) }) }) }));
vi.mock("@/lib/supabase/admin", () => ({
  criarClienteAdmin: () => ({
    from: () => ({ upsert: async (v: { caminho: string; created_at: string }) => (e.fila.push(v), { error: null }) }),
    storage: { from: () => ({
      createSignedUploadUrl: async (c: string) => ({ data: { signedUrl: `https://x/${c}` }, error: null }),
      info: async (c: string) => ({ data: e.arquivos.has(c) ? { size: e.arquivos.get(c)!.length } : null }),
      download: async (c: string) => ({ data: new Blob([new Uint8Array(e.arquivos.get(c)!)]), error: null }),
      remove: async (cs: string[]) => (cs.forEach((c) => e.arquivos.delete(c)), { error: null }),
    }) },
  }),
}));

import { POST } from "@/app/api/conversas/[id]/arquivo/route";
import { GET } from "@/app/api/midia/[id]/route";
import { cifrarBytes } from "@/lib/crypto/aesgcm";
import { prepararProvisorio } from "@/modules/conversas/midia";

const postar = (caminho: string) => {
  const f = new FormData();
  f.set("caminho", caminho);
  f.set("nome", "exame.pdf");
  f.set("mime", "application/pdf");
  return POST(new Request("http://x/", { method: "POST", body: f, headers: { origin: "http://x", host: "x" } }), { params: Promise.resolve({ id: CV }) });
};
const PDF = Buffer.concat([Buffer.from("%PDF-1.7"), Buffer.alloc(6 * 1024 * 1024, 1)]);

beforeEach(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  e.arquivos.clear();
  e.fila.length = 0;
  e.enviar.mockClear();
});

describe("arquivo acima do limite da Vercel", () => {
  it("vai direto ao armazenamento, é conferido, enviado e o provisório some", async () => {
    const { caminho } = await prepararProvisorio(CL, CV);
    expect(e.fila[0].caminho).toBe(caminho); // se a pessoa desistir, a limpeza apaga depois
    expect(new Date(e.fila[0].created_at).getTime()).toBeGreaterThan(Date.now() + 15 * 60_000);
    e.arquivos.set(caminho, PDF);
    expect((await postar(caminho)).status).toBe(200);
    const [, conversa, a] = e.enviar.mock.calls[0] as unknown as [unknown, string, { dados: Buffer; nome: string }];
    expect([conversa, a.nome, a.dados.equals(PDF)]).toEqual([CV, "exame.pdf", true]);
    expect(e.arquivos.size).toBe(0);
  });
  it("não abre arquivo já guardado, de outra conversa ou de outra clínica", async () => {
    const U = "33333333-3333-4333-8333-333333333333";
    for (const c of [`${CL}/${CV}/${U}`, `${CL}/${U}/envio-${U}`, `${U}/${CV}/envio-${U}`, `${CL}/${CV}/../${U}/envio-${U}`]) {
      e.arquivos.set(c, PDF);
      expect((await postar(c)).status, c).toBe(400);
      expect(e.arquivos.has(c)).toBe(true);
    }
    expect(e.enviar).not.toHaveBeenCalled();
  });
  it("recusa grande demais ou que não chegou, e apaga", async () => {
    const { caminho } = await prepararProvisorio(CL, CV);
    expect((await postar(caminho)).status).toBe(400);
    e.arquivos.set(caminho, Buffer.concat([PDF, Buffer.alloc(11 * 1024 * 1024)]));
    expect((await postar(caminho)).status).toBe(400);
    expect(e.arquivos.size).toBe(0);
  });
  it("ao abrir, arquivo grande chega inteiro e em partes", async () => {
    e.arquivos.set("c", cifrarBytes(PDF));
    e.linha = { id: CV, clinica_id: CL, conversa_id: CV, midia_mime: "application/pdf", midia_ref_cifrada: null, midia_caminho: "c" };
    const r = await GET(new Request("http://x"), { params: Promise.resolve({ id: CV }) });
    expect(r.headers.get("content-length")).toBeNull();
    let n = 0;
    const partes: Uint8Array[] = [];
    const leitor = r.body!.getReader();
    for (let x = await leitor.read(); !x.done; x = await leitor.read()) partes.push(((n += 1), x.value));
    expect(n).toBeGreaterThan(10);
    expect(Buffer.concat(partes).equals(PDF)).toBe(true);
  });
});
