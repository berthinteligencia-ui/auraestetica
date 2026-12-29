import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const b = vi.hoisted(() => ({ pedidos: new Map<string, Record<string, string>>(), situacoes: new Map<string, string>(), vivo: true, semTabela: false, aoInserir: null as null | (() => void), n: 0 }));
const w = vi.hoisted(() => ({ conectar: vi.fn(), desconectar: vi.fn(), enviarTexto: vi.fn(), enviarArquivo: vi.fn(), editarNoWhatsapp: vi.fn(), apagarNoWhatsapp: vi.fn(), reagirNoWhatsapp: vi.fn(), marcarLidasNoWhatsapp: vi.fn(), situacao: vi.fn(), clinicasAbertas: vi.fn(() => ["cl"]) }));
const midia = vi.hoisted(() => ({ lerGuardado: vi.fn(async () => Buffer.from("arquivo")), guardarPorId: vi.fn() }));
const socket = vi.hoisted(() => vi.fn());
vi.mock("baileys", async (o) => ({ ...(await o<object>()), default: socket }));
vi.mock("@/modules/whatsapp/aparelho", () => w);
vi.mock("@/modules/conversas/midia", () => midia);
/** as mesmas regras das funções da migration 0033, testadas em tests/db/fila-vercel.test.ts */
vi.mock("@/lib/supabase/admin", () => ({
  criarClienteAdmin: () => ({
    rpc: async (nome: string, p: Record<string, string>) => {
      if (b.semTabela) return { data: null, error: { message: "Could not find the function in the schema cache" } };
      if (nome === "whatsapp_situacao_ler") return { data: { vivo: b.vivo, dados: b.situacoes.get(p.p_clinica) ?? null }, error: null };
      if (nome === "whatsapp_pedido_cancelar") {
        const l = b.pedidos.get(p.p_id)!;
        const ok = l.status === "pendente";
        if (ok) l.status = "cancelado";
        return { data: ok, error: null };
      }
      const pegos = [...b.pedidos.values()].filter((l) => l.status === "pendente");
      pegos.forEach((l) => (l.status = "executando"));
      return { data: pegos.map((l) => ({ ...l })), error: null };
    },
    from: (t: string) => ({
      insert: (v: Record<string, string>) => ({ select: () => ({ single: async () => {
        if (b.semTabela) return { data: null, error: { message: "Could not find the table 'whatsapp_pedidos' in the schema cache" } };
        const id = `p${++b.n}`;
        b.pedidos.set(id, { id, status: "pendente", ...v });
        b.aoInserir?.();
        return { data: { id }, error: null };
      } }) }),
      select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: b.pedidos.get(id) ?? null, error: null }) }) }),
      update: (v: Record<string, string>) => ({ eq: async (_c: string, id: string) => (Object.assign(b.pedidos.get(id)!, v), { error: null }) }),
      delete: () => ({ eq: async (_c: string, id: string) => (b.pedidos.delete(id), {}), not: async () => (b.situacoes.clear(), { error: null }) }),
      upsert: async (v: { clinica_id: string; dados_cifrados: string }) => (expect(t).toBe("whatsapp_situacao"), b.situacoes.set(v.clinica_id, v.dados_cifrados), { error: null }),
    }),
  }),
}));

import { urlDoApp } from "@/lib/url";
import { apagarNoWhatsapp, conectar, desconectar, editarNoWhatsapp, enviarArquivo, enviarTexto, ErroDesconectado, ErroNumero, ErroWhatsapp, marcarLidasNoWhatsapp, pedirArquivoAoMotor, reagirNoWhatsapp, situacao } from "@/modules/whatsapp/conexao";
import { rodada } from "@/modules/whatsapp/motor";

const DESCONECTADO = { status: "desconectado", qrcode: null, paircode: null, numero: null, nomePerfil: null, erro: null };
const CONECTADO = { ...DESCONECTADO, status: "conectado", numero: "5511", nomePerfil: "Clínica" };
/** liga o motor: atende assim que o pedido entra */
const ligar = () => { b.aoInserir = () => void rodada(); };

beforeEach(() => {
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  vi.stubEnv("VERCEL", "1");
  Object.assign(b, { vivo: true, semTabela: false, aoInserir: null });
  b.pedidos.clear();
  b.situacoes.clear();
  vi.clearAllMocks();
  w.situacao.mockReturnValue(CONECTADO);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("telas na Vercel", () => {
  it("o envio passa pela fila, cifrado, e o pedido some depois", async () => {
    ligar();
    w.enviarTexto.mockResolvedValue("WA1");
    const p = enviarTexto("cl", "+5511999990001", "segredo", { encaminhada: true });
    await vi.waitFor(() => expect(b.pedidos.size).toBe(1));
    expect(JSON.stringify([...b.pedidos.values()])).not.toMatch(/segredo|999990001/);
    expect(await p).toBe("WA1");
    expect(w.enviarTexto.mock.calls).toEqual([["cl", "+5511999990001", "segredo", { encaminhada: true }]]);
    expect(b.pedidos.size).toBe(0);
  });
  it("todas as ações chegam ao aparelho com os mesmos dados", async () => {
    ligar();
    w.conectar.mockResolvedValue({ ...DESCONECTADO, status: "conectando" });
    w.enviarArquivo.mockResolvedValue("WA2");
    const arquivo = { classe: "imagem" as const, mime: "image/png", voz: false, nome: "", legenda: "oi", dados: Buffer.from("NAO VAI NA FILA"), caminho: "cl/cv/m" };
    const [estado, , idArquivo] = await Promise.all([
      conectar("cl", "5511999990001"), desconectar("cl"), enviarArquivo("cl", "1@lid", arquivo), editarNoWhatsapp("cl", "1@lid", "a", "novo"), apagarNoWhatsapp("cl", "1@lid", ["a", "b"]),
      reagirNoWhatsapp("cl", "1@lid", "a", true, "👍"), marcarLidasNoWhatsapp("cl", "1@lid", ["x"]), pedirArquivoAoMotor("cl", "m1"),
    ]);
    expect([estado.status, idArquivo]).toEqual(["conectando", "WA2"]);
    expect(w.conectar).toHaveBeenCalledWith("cl", "5511999990001");
    expect(w.desconectar).toHaveBeenCalledWith("cl");
    expect(w.enviarArquivo).toHaveBeenCalledWith("cl", "1@lid", { classe: "imagem", mime: "image/png", voz: false, nome: "", legenda: "oi", dados: Buffer.from("arquivo") }, {});
    expect(midia.lerGuardado).toHaveBeenCalledWith("cl/cv/m");
    expect(w.editarNoWhatsapp).toHaveBeenCalledWith("cl", "1@lid", "a", "novo");
    expect(w.apagarNoWhatsapp).toHaveBeenCalledWith("cl", "1@lid", ["a", "b"]);
    expect(w.reagirNoWhatsapp).toHaveBeenCalledWith("cl", "1@lid", "a", true, "👍");
    expect(w.marcarLidasNoWhatsapp).toHaveBeenCalledWith("cl", "1@lid", ["x"]);
    expect(midia.guardarPorId).toHaveBeenCalledWith("cl", "m1");
  });
  it("arquivo de outra clínica é recusado pelo motor", async () => {
    ligar();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(enviarArquivo("cl", "1@lid", { classe: "imagem", mime: "image/png", voz: false, nome: "", legenda: "", dados: Buffer.alloc(0), caminho: "outra/cv/m" })).rejects.toThrow(/Não foi possível/);
    expect(w.enviarArquivo).not.toHaveBeenCalled();
  });
  it("o erro volta com o mesmo tipo; o inesperado não mostra detalhes", async () => {
    ligar();
    vi.spyOn(console, "error").mockImplementation(() => {});
    w.enviarTexto.mockRejectedValueOnce(new ErroNumero("Este número não tem WhatsApp."));
    await expect(enviarTexto("cl", "1", "a")).rejects.toBeInstanceOf(ErroNumero);
    w.enviarTexto.mockRejectedValueOnce(new Error("senha do banco"));
    await expect(enviarTexto("cl", "1", "a")).rejects.toThrow("Não foi possível concluir no computador do WhatsApp.");
  });
  it("motor desligado: cancela, avisa que não saiu, e nada é enviado quando ele volta", async () => {
    vi.useFakeTimers();
    const p = enviarTexto("cl", "1", "a").catch((e) => e);
    await vi.advanceTimersByTimeAsync(11_000);
    const e = await p;
    expect(e).toBeInstanceOf(ErroDesconectado);
    expect(e.message).toMatch(/desligado/);
    await rodada();
    expect(w.enviarTexto).not.toHaveBeenCalled();
  });
  it("começou e não respondeu: diz para conferir, sem repetir", async () => {
    vi.useFakeTimers();
    ligar();
    w.enviarTexto.mockReturnValue(new Promise(() => {}));
    const p = enviarTexto("cl", "1", "a").catch((e) => e);
    await vi.advanceTimersByTimeAsync(80_000);
    const e = await p;
    expect(e).toBeInstanceOf(ErroWhatsapp);
    expect(e).not.toBeInstanceOf(ErroDesconectado);
    expect(e.message).toMatch(/Confira no celular/);
    expect(w.enviarTexto).toHaveBeenCalledTimes(1);
  });
  it("situação: publicada cifrada; sem sinal do motor, consta desconectado", async () => {
    w.situacao.mockReturnValue({ ...CONECTADO, qrcode: "data:image/png;base64,QR" });
    await rodada();
    expect(b.situacoes.get("cl")).not.toContain("data:image");
    expect(await situacao("cl")).toMatchObject({ status: "conectado", qrcode: "data:image/png;base64,QR" });
    b.vivo = false;
    expect(await situacao("cl")).toMatchObject({ status: "desconectado", erro: expect.stringMatching(/desligado/) });
  });
  it("sem a atualização do banco: o motor espera calado e a tela diz o que falta", async () => {
    b.semTabela = true;
    expect(await rodada()).toBe(60_000);
    expect((await situacao("cl")).erro).toMatch(/atualizar-0033/);
    await expect(enviarTexto("cl", "1", "a")).rejects.toThrow(/atualizar-0033/);
  });
  it("nunca abre o WhatsApp nem liga as rotinas", async () => {
    const real = await vi.importActual<typeof import("@/modules/whatsapp/aparelho")>("@/modules/whatsapp/aparelho");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await real.conectar("cl")).status).toBe("desconectado");
    await real.reconectarTodas();
    expect(socket).not.toHaveBeenCalled();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://x");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "x");
    const { iniciarServicos } = await import("@/modules/whatsapp/inicializacao");
    iniciarServicos();
    expect((globalThis as { __rotinas?: boolean }).__rotinas).toBeUndefined();
    vi.stubEnv("CRON_SECRET", "s".repeat(40));
    const { POST } = await import("@/app/api/jobs/executar/route");
    expect((await POST(new Request("http://x", { method: "POST", headers: { authorization: `Bearer ${"s".repeat(40)}` } }))).status).toBe(409);
  });
  it("fora da Vercel fala direto com o aparelho", async () => {
    vi.stubEnv("VERCEL", "");
    w.enviarTexto.mockResolvedValue("WA3");
    expect(await enviarTexto("cl", "1", "a")).toBe("WA3");
    expect((await situacao("cl")).status).toBe("conectado");
    expect(b.pedidos.size).toBe(0);
  });
  it("endereço: ignora o localhost copiado para a Vercel", () => {
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "clinica.vercel.app");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    expect(urlDoApp()).toBe("https://clinica.vercel.app");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.exemplo.com/");
    expect(urlDoApp()).toBe("https://app.exemplo.com");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3001");
    expect(urlDoApp()).toBe("http://localhost:3001");
  });
});

