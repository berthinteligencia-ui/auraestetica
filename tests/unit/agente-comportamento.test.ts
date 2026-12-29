import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ update: vi.fn(), config: {} as Record<string, unknown> }));
vi.mock("@/lib/auth/sessao", () => ({ exigirPerfil: async () => ({ clinicaId: "cl" }), exigirPerfilAcao: async () => ({ clinicaId: "cl" }) }));
vi.mock("@/lib/supabase/server", () => ({
  criarClienteServidor: async () => ({
    from: () => ({
      select: () => ({ maybeSingle: async () => ({ data: m.config, error: null }) }),
      update: (v: unknown) => (m.update(v), { eq: async () => ({ error: null }) }),
    }),
  }),
}));
vi.mock("@/modules/agente/agente", () => ({ listarModelos: vi.fn(), testarIa: vi.fn() }));
vi.mock("@/modules/agente/dados", () => ({ chavesSalvas: async () => ({ chaves: { claude: "abcd" }, bancoAtualizado: true }), iaDaClinica: async () => ({}) }));
vi.mock("@/modules/whatsapp/conexao", () => ({ situacao: async () => ({ status: "conectado" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import AgentePage from "@/app/(painel)/configuracoes/agente/page";
import { salvarAgente } from "@/modules/agente/actions";
import { promptDaClinica } from "@/modules/agente/prompt";

const base = { ativo: true, nome: "Bia", instrucoes: "Só particular.", pode_agendar: true, limite_diario: 40 };
const clinica = { nome: "X", telefone: null, ramo: null, endereco: null, fuso: "America/Sao_Paulo" };
const tela = async () => renderToStaticMarkup(await AgentePage({ searchParams: Promise.resolve({}) }));
const form = (extra: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ nome: "Bia", instrucoes: "", limite_diario: "40", ...extra })) fd.set(k, v);
  return fd;
};
beforeEach(() => {
  m.update.mockClear();
  m.config = { ...base, comportamento: "Fale com calma." };
});

it("o comportamento entra no prompt depois do estilo padrão e antes das regras; vazio não muda nada", () => {
  const p = promptDaClinica({ ...base, comportamento: " Sem emojis. " }, clinica, []);
  const posicoes = ["# Como escrever", '"""\nSem emojis.\n"""', "Elas não mudam", "# Regras"].map((x) => p.indexOf(x));
  expect(posicoes).not.toContain(-1);
  expect(posicoes).toEqual([...posicoes].sort((a, b) => a - b));
  const padrao = promptDaClinica(base, clinica, []);
  expect(padrao).not.toContain("Comportamento definido");
  expect(promptDaClinica({ ...base, comportamento: "  " }, clinica, [])).toBe(padrao);
});
it("a tela mostra o campo com o texto salvo", async () => {
  const h = await tela();
  expect(h).toContain('name="comportamento"');
  expect(h).toContain("Fale com calma.");
  expect(h).not.toContain("atualizar-0034");
});
it("banco sem a migration: explica o que rodar, esconde o campo e mantém o resto da configuração", async () => {
  m.config = base;
  const h = await tela();
  expect(h).toContain("atualizar-0034.sql");
  expect(h).not.toContain('name="comportamento"');
  expect(h).toContain("Só particular.");
});
it("grava o comportamento, inclusive em branco; sem o campo, não mexe nele; texto longo é recusado", async () => {
  await salvarAgente({}, form({ comportamento: " Seja breve. " }));
  expect(m.update).toHaveBeenLastCalledWith(expect.objectContaining({ comportamento: "Seja breve." }));
  await salvarAgente({}, form({ comportamento: "" }));
  expect(m.update).toHaveBeenLastCalledWith(expect.objectContaining({ comportamento: "" }));
  await salvarAgente({}, form());
  expect(m.update.mock.lastCall?.[0]).not.toHaveProperty("comportamento");
  m.update.mockClear();
  expect((await salvarAgente({}, form({ comportamento: "a".repeat(3001) }))).erros?.comportamento).toMatch(/3\.000/);
  expect(m.update).not.toHaveBeenCalled();
});
