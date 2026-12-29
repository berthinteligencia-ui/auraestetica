import { beforeEach, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
const e = vi.hoisted(() => ({ post: null as unknown, chave: "k" as string | null, gerar: true, afetou: true, update: vi.fn(), filtros: [] as unknown[][], apagar: vi.fn() }));
const banco = (admin: boolean) => ({
  from: (t: string) => {
    let gravou = false;
    const p: unknown = new Proxy({}, { get: (_, k) => {
      if (k === "then") return (ok: (v: unknown) => unknown) => ok({ data: gravou && e.afetou ? [{ id: "1" }] : [], error: null });
      if (k === "maybeSingle") return async () => ({ data: t === "marketing_config" ? { gerar_midia: e.gerar } : e.post, error: null });
      return (...a: unknown[]) => {
        if (k === "update") { gravou = true; e.update(a[0]); }
        if (admin && k === "eq") e.filtros.push(a);
        return p;
      };
    } });
    return p;
  },
});
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth/sessao", () => ({ exigirPerfilAcao: async () => ({ clinicaId: "c1", papel: "admin" }) }));
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => banco(false) }));
vi.mock("@/lib/supabase/admin", () => ({ criarClienteAdmin: () => banco(true) }));
vi.mock("@/modules/agente/agente", () => ({ listarModelos: vi.fn() }));
vi.mock("@/modules/agente/dados", () => ({ gravarChave: vi.fn(), iaDaClinica: vi.fn(), lerChave: async () => e.chave }));
vi.mock("@/modules/marketing/dados", () => ({ montarContexto: vi.fn(), removerInstagram: vi.fn(), salvarInstagram: vi.fn() }));
vi.mock("@/modules/marketing/agentes", () => ({ conversar: vi.fn() }));
vi.mock("@/modules/marketing/armazenamento", () => ({ guardar: vi.fn(), apagar: e.apagar, baixar: vi.fn(), enderecoDeEnvio: vi.fn(), espiar: vi.fn(), novoCaminho: vi.fn() }));

import { fotosDasPaginas } from "@/modules/marketing/actions";

const ID = "00000000-0000-4000-8000-000000000001";
const slides = [{ titulo: "Capa", texto: "", caminho: "p0" }, { titulo: "Dois", texto: "b", caminho: "p1", foto: "f1" }, { titulo: "Três", texto: "c", caminho: "p2", falha_foto: "x" }];
const pedir = (paginas: string[], v: Record<string, string> = {}) => {
  const f = new FormData();
  for (const p of paginas) f.append("pagina", p);
  for (const [k, x] of Object.entries(v)) f.set(k, x);
  return fotosDasPaginas(ID, 7, {}, f);
};
const gravado = () => e.update.mock.calls[0][0] as Linha;
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(e, { post: { formato: "carrossel", foto_capa: "capa", slides }, chave: "k", gerar: true, afetou: true, filtros: [] });
});

it("marca só as páginas pedidas, mantém texto e foto atual, e trava na versão da tela", async () => {
  expect(await pedir(["1", "2"], { acao: "criar", instrucao: "tons de verde" })).toMatchObject({ ok: true });
  expect(gravado()).toMatchObject({ status: "midia", instrucao: "tons de verde", midia_propria: true, refacoes: 1, slides: [slides[0], { ...slides[1], pedir_foto: true }, { titulo: "Três", texto: "c", caminho: "p2", pedir_foto: true }] });
  expect(gravado()).not.toHaveProperty("foto_capa");
  expect(e.filtros).toEqual(expect.arrayContaining([["clinica_id", "c1"], ["versao", 7]]));
  expect(e.apagar).not.toHaveBeenCalled();
});
it("tirar: apaga só as marcadas; o aviso de IA some quando não sobra foto", async () => {
  await pedir(["1"], { acao: "tirar" });
  expect((gravado().slides as Linha[])[1]).toEqual({ titulo: "Dois", texto: "b", caminho: "p1" });
  expect(gravado()).not.toHaveProperty("midia_ia"); // a capa continua
  expect(e.apagar.mock.calls[0][0].filter(Boolean)).toEqual(["f1"]);
  e.update.mockClear();
  await pedir(["0", "1"], { acao: "tirar" });
  expect(gravado()).toMatchObject({ foto_capa: null, midia_ia: false });
});
it("recusa sem gravar: nada marcado, página que não existe, sem chave, criação desligada; e avisa se o post mudou", async () => {
  for (const x of [[], ["9"], ["a"], ["-1"]]) expect((await pedir(x)).erro).toMatch(/Marque/);
  e.chave = null;
  expect((await pedir(["1"])).erro).toMatch(/Gemini/);
  e.gerar = false;
  expect((await pedir(["1"])).erro).toMatch(/desligada/);
  expect(e.update).not.toHaveBeenCalled();
  Object.assign(e, { chave: "k", gerar: true, afetou: false });
  expect((await pedir(["1"], { acao: "tirar" })).erro).toMatch(/mudou/);
  expect(e.apagar).not.toHaveBeenCalled();
});
