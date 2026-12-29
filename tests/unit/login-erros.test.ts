import { beforeEach, expect, it, vi } from "vitest";

const entrada = vi.hoisted(() => ({ erro: null as null | object }));
vi.mock("@/lib/rate-limit", () => ({ excedeuLimite: () => false, ipDaRequisicao: async () => "1" }));
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => ({ auth: { signInWithPassword: async () => ({ error: entrada.erro }) }, rpc: async () => ({}) }) }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(u); } }));
import { entrar } from "@/modules/auth/actions";

const tentar = () => { const f = new FormData(); f.set("email", "a@b.com"); f.set("senha", "x"); return entrar({}, f); };
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

it("senha errada diz que é a senha", async () => {
  entrada.erro = { status: 400, code: "invalid_credentials", message: "Invalid login credentials" };
  expect((await tentar()).erro).toBe("E-mail ou senha incorretos.");
});
it.each([[401, "Invalid API key"], [0, "fetch failed"], [500, "x"]])("erro %i de configuração não culpa a senha", async (status, message) => {
  entrada.erro = { status, name: "AuthApiError", message };
  expect((await tentar()).erro).toContain("chaves do Supabase");
});
it("limite de tentativas", async () => {
  entrada.erro = { status: 429, code: "over_request_rate_limit", message: "x" };
  expect((await tentar()).erro).toContain("Muitas tentativas");
});
it("sem erro, entra", async () => {
  entrada.erro = null;
  await expect(tentar()).rejects.toThrow("/dashboard");
});
