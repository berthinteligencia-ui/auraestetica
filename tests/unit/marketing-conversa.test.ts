import { beforeEach, expect, it, vi } from "vitest";
import sharp from "sharp";

const e = vi.hoisted(() => ({ conversar: vi.fn(), rpc: vi.fn(), update: vi.fn(), guardar: vi.fn(), apagar: vi.fn(), falha: null as { message: string } | null }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`ir:${u}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth/sessao", () => ({ exigirPerfilAcao: async () => ({ clinicaId: "c1", papel: "admin", fusoHorario: "America/Sao_Paulo" }) }));
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => ({ rpc: e.rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ criarClienteAdmin: () => ({ from: () => ({ update: (v: unknown) => { e.update(v); return { eq: () => ({ eq: async () => ({ error: e.falha }) }) }; } }) }) }));
vi.mock("@/modules/agente/agente", () => ({ listarModelos: vi.fn() }));
vi.mock("@/modules/agente/dados", () => ({ gravarChave: vi.fn(), iaDaClinica: async () => ({ provedor: "claude" }) }));
vi.mock("@/modules/marketing/dados", () => ({ montarContexto: async () => ({}), removerInstagram: vi.fn(), salvarInstagram: vi.fn() }));
vi.mock("@/modules/marketing/agentes", () => ({ conversar: e.conversar }));
vi.mock("@/modules/marketing/armazenamento", () => ({ guardar: e.guardar, apagar: e.apagar, baixar: vi.fn(), enderecoDeEnvio: vi.fn(), espiar: vi.fn(), novoCaminho: vi.fn() }));

import { conversarComAgente, criarPost } from "@/modules/marketing/actions";

const png = async () => new File([new Uint8Array(await sharp({ create: { width: 2400, height: 1200, channels: 4, background: "#0f08" } }).png().toBuffer())], "a.png");
const form = (v: Record<string, string | File | File[]>) => { const f = new FormData(); for (const [k, x] of Object.entries(v)) for (const y of [x].flat()) f.append(k, y); return f; };
const oi = [{ de: "pessoa" as const, texto: "o que acha?" }];
const post = { tema: "Tema bom", instrucao: "" };

beforeEach(() => {
  vi.clearAllMocks();
  e.falha = null;
  e.conversar.mockResolvedValue({ mensagem: "ok", proposta: null });
  e.rpc.mockResolvedValue({ data: "p1", error: null });
  e.guardar.mockResolvedValue("c1/p1/foto.jpg");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

it("a imagem chega à IA em JPEG, em tamanho razoável, e nada é guardado", async () => {
  expect(await conversarComAgente("diretor", oi, form({ imagem: [await png(), await png()] }))).toEqual({ mensagem: "ok", proposta: null });
  const anexos = e.conversar.mock.calls[0][4] as { mime: string; base64: string }[];
  expect(anexos).toHaveLength(2);
  expect(await sharp(Buffer.from(anexos[0].base64, "base64")).metadata()).toMatchObject({ format: "jpeg", width: 1568, height: 784 });
  expect(e.guardar).not.toHaveBeenCalled();
});
it("recusa arquivo que não é foto e imagens demais, sem chamar a IA", async () => {
  expect(await conversarComAgente("diretor", oi, form({ imagem: new File(["<html>teste de texto</html>"], "a.jpg", { type: "image/jpeg" }) }))).toEqual({ erro: expect.stringContaining("JPG") });
  const p = await png();
  expect(await conversarComAgente("diretor", oi, form({ imagem: [p, p, p, p] }))).toEqual({ erro: expect.stringContaining("no máximo 3") });
  expect(e.conversar).not.toHaveBeenCalled();
});
it("conversa sem imagem continua igual", async () => {
  await conversarComAgente("diretor", oi);
  expect(e.conversar.mock.calls[0][4]).toEqual([]);
});
it("foto da conversa vira a imagem do post ou a capa do carrossel, sem geração paga", async () => {
  for (const [formato, campos] of [["imagem", { midia_caminho: "c1/p1/foto.jpg", midia_mime: "image/jpeg" }], ["carrossel", { foto_capa: "c1/p1/foto.jpg" }]] as const) {
    await expect(criarPost({}, form({ ...post, formato, foto: await png() }))).rejects.toThrow("ir:/campanhas/equipe/p1");
    expect(e.rpc).toHaveBeenLastCalledWith("marketing_criar_post", expect.objectContaining({ p_formato: formato, p_midia_propria: true }));
    expect(e.update).toHaveBeenLastCalledWith(campos);
  }
});
it("foto inválida ou em vídeo não cria post; falha ao guardar não deixa arquivo solto nem duplica o post", async () => {
  expect((await criarPost({}, form({ ...post, formato: "imagem", foto: new File(["isto não é uma foto"], "x.jpg") }))).erro).toMatch(/abrir a foto/);
  expect((await criarPost({}, form({ ...post, formato: "reel", foto: await png() }))).erro).toMatch(/vídeo/);
  expect(e.rpc).not.toHaveBeenCalled();
  e.falha = { message: "x" };
  await expect(criarPost({}, form({ ...post, formato: "imagem", foto: await png() }))).rejects.toThrow("ir:");
  expect(e.apagar).toHaveBeenCalledWith(["c1/p1/foto.jpg"]);
  expect(e.rpc).toHaveBeenCalledTimes(1);
});
