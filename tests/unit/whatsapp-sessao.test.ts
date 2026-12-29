import { beforeEach, describe, expect, it, vi } from "vitest";

const tabela = vi.hoisted(() => new Map<string, string>());
const idas = vi.hoisted(() => ({ gravacoes: 0, atraso: 0 }));
vi.mock("@/lib/supabase/admin", () => ({
  criarClienteAdmin: () => ({
    from: () => ({
      select: () => ({ eq: (_c: string, cl: string) => ({ in: async (_k: string, ks: string[]) => ({ data: ks.filter((k) => tabela.has(`${cl}|${k}`)).map((k) => ({ chave: k, valor_cifrado: tabela.get(`${cl}|${k}`) })), error: null }),
        like: (_k: string, padrao: string) => ({ order: () => ({ range: async (de: number, ate: number) => ({ data: [...tabela].filter(([k]) => k.startsWith(`${cl}|${padrao.slice(0, -1)}`)).sort().slice(de, ate + 1).map(([k, v]) => ({ chave: k.slice(cl.length + 1), valor_cifrado: v })), error: null }) }) }),
      }) }),
      upsert: async (ls: { clinica_id: string; chave: string; valor_cifrado: string }[]) => (idas.gravacoes++, await new Promise((r) => setTimeout(r, idas.atraso)), ls.forEach((l) => tabela.set(`${l.clinica_id}|${l.chave}`, l.valor_cifrado)), { error: null }),
      delete: () => ({ eq: (_c: string, cl: string) => ({ in: async (_k: string, ks: string[]) => (ks.forEach((k) => tabela.delete(`${cl}|${k}`)), { error: null }) }) }),
    }),
  }),
}));

import { carregarSessao } from "@/modules/whatsapp/sessao";
import { acaoParaQueda, esperaReconexao } from "@/modules/whatsapp/utils";

beforeEach(() => {
  tabela.clear();
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
});

describe("sessão guardada no banco", () => {
  it("volta idêntica depois de reiniciar e fica cifrada", async () => {
    const a = await carregarSessao("A");
    await a.salvarCreds();
    await a.keys.set({ session: { x: new Uint8Array([1, 2, 3]) }, "message-secret": { m: new Uint8Array([9]) } } as unknown as Parameters<typeof a.keys.set>[0]);
    const b = await carregarSessao("A");
    expect(Buffer.from(b.creds.noiseKey.private).equals(Buffer.from(a.creds.noiseKey.private))).toBe(true);
    expect(b.creds.registrationId).toBe(a.creds.registrationId);
    expect([...(await b.keys.get("session", ["x", "y"])).x]).toEqual([1, 2, 3]);
    expect([...tabela.keys()].sort()).toEqual(["A|creds", "A|session:x"]);
    expect([...tabela.values()].join()).not.toContain("noiseKey");
  });
  it("chave removida some e as clínicas não se misturam", async () => {
    const a = await carregarSessao("A");
    await a.salvarCreds();
    await a.keys.set({ session: { x: new Uint8Array([1]) } });
    await a.keys.set({ session: { x: null } });
    expect(await a.keys.get("session", ["x"])).toEqual({});
    expect((await carregarSessao("B")).creds.registrationId === a.creds.registrationId && tabela.has("B|creds")).toBe(false);
  });
});

describe("contatos em massa ao parear", () => {
  it("milhares chegam um a um sem segurar as mensagens, vão em lotes e voltam ao reiniciar", async () => {
    const a = await carregarSessao("A");
    idas.gravacoes = 0;
    idas.atraso = 20;
    const t0 = Date.now();
    for (let i = 0; i < 1500; i++) await a.keys.set({ "lid-mapping": { [String(i)]: `L${i}` } });
    expect(Date.now() - t0).toBeLessThan(5000); // uma ida ao banco por contato levaria 30 s
    expect(await a.keys.get("lid-mapping", ["1499"])).toEqual({ "1499": "L1499" });
    await a.correspondencias.descarregar();
    idas.atraso = 0;
    expect(idas.gravacoes).toBeLessThan(30);
    const b = await carregarSessao("A");
    expect(await b.keys.get("lid-mapping", ["0", "1499", "x"])).toEqual({ "0": "L0", "1499": "L1499" });
  });
  it("ao sair, nada pendente é gravado de volta", async () => {
    const a = await carregarSessao("A");
    await a.keys.set({ "lid-mapping": { "1": "L1" } });
    await a.correspondencias.descartar();
    await new Promise((r) => setTimeout(r, 1200));
    expect(tabela.size).toBe(0);
  });
});

describe("queda da conexão", () => {
  it("decide o que fazer pelo código", () => {
    expect(acaoParaQueda(515, false).acao).toBe("reiniciar");
    expect(acaoParaQueda(401, true).acao).toBe("esquecer");
    expect(acaoParaQueda(440, true).acao).toBe("parar");
    expect(acaoParaQueda(408, false).acao).toBe("esquecer");
    expect(acaoParaQueda(408, true).acao).toBe("reconectar");
    expect(acaoParaQueda(undefined, true).acao).toBe("reconectar");
  });
  it("espera cada vez mais, até 1 minuto", () => {
    expect([0, 1, 2, 20].map(esperaReconexao)).toEqual([2000, 4000, 8000, 60_000]);
  });
});
