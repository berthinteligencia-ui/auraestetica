import { afterEach, expect, it, vi } from "vitest";

const executarJobs = vi.hoisted(() => vi.fn(async () => ({ lembretes: { reservados: 0, enviados: 0, falhas: 0 }, erros: [] })));
vi.mock("@/modules/jobs/executar", () => ({ executarJobs }));
vi.mock("@/lib/auth/sessao", () => ({ exigirPerfilAcao: async () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(u); } }));
import { processarAgora } from "@/modules/lembretes/actions";

afterEach(() => { vi.unstubAllEnvs(); executarJobs.mockClear(); });

it("'Processar agora' nunca roda as rotinas dentro da Vercel", async () => {
  vi.stubEnv("VERCEL", "1");
  await expect(processarAgora()).rejects.toThrow("/lembretes?erro=");
  expect(executarJobs).not.toHaveBeenCalled();
});

it("no computador ligado, roda", async () => {
  vi.stubEnv("VERCEL", "");
  await expect(processarAgora()).rejects.toThrow("/lembretes?reservados=0");
  expect(executarJobs).toHaveBeenCalledOnce();
});
