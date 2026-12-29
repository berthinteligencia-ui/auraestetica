import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

type Linha = Record<string, unknown>;
const e = vi.hoisted(() => ({
  fila: [] as Record<string, unknown>[],
  post: {} as Record<string, unknown>,
  reservaValida: true,
  gravacoes: [] as { tabela: string; op: string; v: Record<string, unknown> }[],
  gastar: true as boolean,
  gemini: "chave-gemini" as string | null,
  semana: null as { message: string } | null,
  agentes: { planejar: vi.fn(), escrever: vi.fn(), escreverCarrossel: vi.fn(), dirigir: vi.fn(), fotografar: vi.fn(), revisar: vi.fn(), analisar: vi.fn() },
  arm: { apagar: vi.fn(async () => undefined), baixar: vi.fn(async () => Buffer.from("x")), guardar: vi.fn(async () => "c/p/novo"), enderecoDeLeitura: vi.fn(async () => "https://x.supabase.co/a.jpg") },
  marcarErro: vi.fn(async () => undefined),
}));
vi.mock("@/lib/supabase/admin", () => ({
  criarClienteAdmin: () => ({
    rpc: async (n: string) => {
      if (n === "marketing_semana") return { data: 0, error: e.semana };
      if (n === "marketing_reservar") return { data: e.fila.splice(0, 1), error: null };
      if (n === "marketing_gastar") return { data: e.gastar ? 5 : null, error: null };
      return { data: null, error: null };
    },
    from: (tabela: string) => {
      let op = "select";
      let resposta: unknown = null;
      const p: unknown = new Proxy({}, {
        get(_, prop: string) {
          if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: resposta, error: null });
          if (prop === "maybeSingle") return async () => ({ data: e.post, error: null });
          return (v: Linha) => {
            if (prop === "update" || prop === "insert") {
              op = prop;
              e.gravacoes.push({ tabela, op, v });
              if (e.reservaValida && prop === "update") e.post = { ...e.post, ...v };
            }
            if (prop === "select") resposta = op === "update" ? (e.reservaValida ? [{ id: "1" }] : []) : [];
            return p;
          };
        },
      });
      return p;
    },
  }),
}));
vi.mock("@/modules/agente/dados", () => ({ iaDaClinica: async () => ({ provedor: "claude", modelo: "m", chave: "k" }), lerChave: async () => e.gemini }));
vi.mock("@/modules/marketing/agentes", async (o) => ({ ...(await o<object>()), ...e.agentes }));
vi.mock("@/modules/marketing/armazenamento", () => e.arm);
vi.mock("@/modules/marketing/dados", () => ({
  anotar: vi.fn(async () => undefined), marcarErroInstagram: e.marcarErro, salvarInstagram: vi.fn(),
  lerInstagram: async () => ({ id: "77", usuario: "clinica", token: "TOKEN-SECRETO", expiraEm: "", erro: null }),
  montarContexto: async () => ({ clinica: { nome: "C", ramo: null, cidade: null }, config: { gerar_midia: true }, servicos: [], profissionais: [], recentes: [], analise: null, fuso: "America/Sao_Paulo" }),
}));

import type { EntradaIa, Rodada, SessaoIa } from "@/modules/agente/provedores/tipos";
import { sessaoClaude, type ClienteClaude } from "@/modules/agente/provedores/claude";
import { sessaoGemini } from "@/modules/agente/provedores/gemini";
import { conversar } from "@/modules/marketing/agentes";
import { gerarMidia, normalizarImagem } from "@/modules/marketing/gerar-midia";
import { conferirConta, lerMetricas } from "@/modules/marketing/instagram";
import { processarMarketing } from "@/modules/marketing/runner";
import { montarTexto, NAO_PUBLICA_INTERNO, normalizarHashtags, OBJETIVO_INTERNO, problemaNoTexto, reconhecerMidia, type Post } from "@/modules/marketing/tipos";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
const web = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const pedidos = (trecho: string) => web.mock.calls.filter(([u]) => u.includes(trecho));
const base = { id: "p1", clinica_id: "c1", formato: "imagem", tema: "Gengiva", objetivo: "", angulo: "", instrucao: null, legenda: "Texto", hashtags: ["#a"], texto_alt: "alt", midia_propria: false, midia_caminho: "c/p/a.jpg", midia_mime: "image/jpeg", midia_ia: true, refacoes: 0, texto_final: "Texto final", tentativas: 1, publicando_desde: new Date().toISOString(), publish_enviado_em: null, container_id: null, created_at: new Date().toISOString() };
const rodar = async (tipo: string, p: Linha = {}) => {
  e.post = { ...base, status: tipo, ...p };
  e.fila = [{ tipo, id: "p1", clinica: "c1", reserva: "r1" }];
  await processarMarketing();
  return e.post as unknown as Post & { ig_media_id?: string };
};

beforeEach(() => {
  Object.assign(e, { gravacoes: [], reservaValida: true, gastar: true, gemini: "chave-gemini", semana: null });
  for (const f of [...Object.values(e.agentes), ...Object.values(e.arm), e.marcarErro]) f.mockClear();
  web.mockReset();
  vi.stubGlobal("fetch", web);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.unstubAllGlobals());

describe("publicação no máximo uma vez", () => {
  it("cria o arquivo no Instagram com o texto aprovado, o rótulo de IA e sem token no endereço", async () => {
    web.mockResolvedValueOnce(json({ id: "cont1" }));
    expect(await rodar("agendado")).toMatchObject({ status: "publicando", container_id: "cont1" });
    const [url, init] = web.mock.calls[0];
    expect(url).toBe("https://graph.instagram.com/v27.0/77/media");
    expect(JSON.parse(String(init?.body))).toEqual({ image_url: "https://x.supabase.co/a.jpg", alt_text: "alt", caption: "Texto final", is_ai_generated: true });
    expect(pedidos("media_publish")).toHaveLength(0);
  });
  it("pronto: registra a intenção antes de pedir, publica e guarda o link", async () => {
    web.mockImplementation(async (u) => {
      if (u.includes("status_code")) return json({ status_code: "FINISHED" });
      if (u.includes("media_publish")) {
        expect(e.post.publish_enviado_em).toBeTruthy();
        return json({ id: "m9" });
      }
      return json({ permalink: "https://instagram.com/p/x" });
    });
    expect(await rodar("publicando", { container_id: "k" })).toMatchObject({ status: "publicado", ig_media_id: "m9", permalink: "https://instagram.com/p/x" });
  });
  it("resposta perdida: nunca pede de novo; confere e recupera o post", async () => {
    web.mockImplementation(async (u) => {
      if (u.includes("status_code")) return json({ status_code: "FINISHED" });
      throw new Error("rede");
    });
    expect((await rodar("publicando", { container_id: "k" })).status).toBe("publicando");
    const enviado = e.post.publish_enviado_em;
    expect(pedidos("media_publish")).toHaveLength(1);
    await rodar("publicando", { container_id: "k", publish_enviado_em: enviado });
    expect(pedidos("media_publish")).toHaveLength(1);
    web.mockImplementation(async (u) => (u.includes("status_code") ? json({ status_code: "PUBLISHED" }) : json({ data: [{ id: "m1", caption: "Texto final", timestamp: new Date().toISOString(), permalink: "L" }] })));
    expect(await rodar("publicando", { container_id: "k", publish_enviado_em: enviado })).toMatchObject({ status: "publicado", ig_media_id: "m1", permalink: "L" });
    expect(pedidos("media_publish")).toHaveLength(1);
  });
  it("sem confirmação depois de 15 minutos, ou com erro na conferência, manda olhar o perfil", async () => {
    const velho = new Date(Date.now() - 16 * 60_000).toISOString();
    web.mockResolvedValueOnce(json({ status_code: "FINISHED" }));
    expect(await rodar("publicando", { container_id: "k", publish_enviado_em: velho })).toMatchObject({ status: "falhou", erro: expect.stringContaining("Olhe o perfil") });
    web.mockResolvedValueOnce(json({ error: { message: "limit", code: 4 } }, 400));
    expect(await rodar("publicando", { container_id: "k", publish_enviado_em: velho })).toMatchObject({ status: "falhou", erro: expect.stringContaining("Olhe o perfil") });
    expect(pedidos("media_publish")).toHaveLength(0);
  });
  it("se a pessoa mexeu no post enquanto isso, não publica", async () => {
    e.reservaValida = false;
    web.mockResolvedValueOnce(json({ status_code: "FINISHED" }));
    await rodar("publicando", { container_id: "k" });
    expect(pedidos("media_publish")).toHaveLength(0);
  });
  it("acesso vencido vira aviso para reconectar, sem mostrar o token", async () => {
    web.mockResolvedValueOnce(json({ error: { message: "bad TOKEN-SECRETO", code: 190 } }, 400));
    const p = await rodar("agendado");
    expect(p).toMatchObject({ status: "falhou", erro: expect.stringContaining("conecte de novo") });
    expect(e.marcarErro).toHaveBeenCalled();
    web.mockResolvedValueOnce(json({ error: { message: "bad TOKEN-SECRETO", code: 100 } }, 400));
    expect((await rodar("agendado")).erro).not.toContain("SECRETO");
  });
});

describe("acervo interno", () => {
  const interno = { objetivo: OBJETIVO_INTERNO };
  it("o revisor só avisa: não manda reescrever nem refaz a mídia", async () => {
    e.agentes.revisar.mockResolvedValue({ problemas_texto: ["Mostra antes e depois."], problemas_midia: ["Parece paciente."] });
    expect(await rodar("revisao", interno)).toMatchObject({ status: "aprovacao", midia_caminho: "c/p/a.jpg", parecer: { aprovado: false } });
    expect(e.arm.apagar).not.toHaveBeenCalled();
  });
  it("nunca chega ao Instagram, mesmo se estiver agendado", async () => {
    expect(await rodar("agendado", interno)).toMatchObject({ status: "falhou", erro: NAO_PUBLICA_INTERNO });
    expect(web).not.toHaveBeenCalled();
  });
});

describe("produção", () => {
  it("texto pronto segue para a mídia; com foto própria vai direto para a revisão", async () => {
    e.agentes.escrever.mockResolvedValue({ legenda: "Nova", hashtags: ["#Um", "dois"] });
    expect(await rodar("redacao", { midia_caminho: null })).toMatchObject({ status: "midia", legenda: "Nova", hashtags: ["#Um", "#dois"] });
    expect((await rodar("redacao", { midia_caminho: null, midia_propria: true })).status).toBe("revisao");
  });
  it("sem chave do Gemini ou sem saldo no teto: não gera nada e pede a foto da clínica", async () => {
    e.gemini = null;
    expect(await rodar("midia", { midia_caminho: null })).toMatchObject({ status: "revisao", midia_propria: true });
    e.gemini = "k";
    e.gastar = false;
    e.agentes.dirigir.mockResolvedValue({ pedido_en: "x", texto_alternativo: "y" });
    expect(await rodar("midia", { midia_caminho: null })).toMatchObject({ status: "revisao", midia_propria: true });
    expect(web).not.toHaveBeenCalled();
  });
  it("geração que falha nunca se repete sozinha; recusa do Google zera o gasto, demora não", async () => {
    e.agentes.dirigir.mockResolvedValue({ pedido_en: "x", texto_alternativo: "y" });
    const zerou = () => e.gravacoes.some((g) => g.tabela === "marketing_atividades" && g.v.custo_usd === 0);
    web.mockResolvedValueOnce(json({}, 403));
    expect(await rodar("midia", { midia_caminho: null })).toMatchObject({ status: "falhou", erro: expect.stringContaining("pagamento") });
    expect(web).toHaveBeenCalledTimes(1);
    expect(zerou()).toBe(true);
    e.gravacoes = [];
    web.mockRejectedValueOnce(new Error("timeout"));
    expect((await rodar("midia", { midia_caminho: null })).status).toBe("falhou");
    expect(web).toHaveBeenCalledTimes(2);
    expect(zerou()).toBe(false);
  });
  it("revisor devolve uma vez só; na segunda, quem decide é a pessoa, com o problema à vista", async () => {
    e.agentes.revisar.mockResolvedValue({ problemas_texto: ["Promete resultado."], problemas_midia: [] });
    expect(await rodar("revisao")).toMatchObject({ status: "redacao", refacoes: 1, midia_caminho: "c/p/a.jpg", instrucao: expect.stringContaining("Promete") });
    expect(await rodar("revisao", { refacoes: 1 })).toMatchObject({ status: "aprovacao", parecer: { aprovado: false, problemas: ["Promete resultado."], viuMidia: true } });
  });
  it("mídia ruim feita pela IA é refeita e apagada; a da clínica nunca é", async () => {
    e.agentes.revisar.mockResolvedValue({ problemas_texto: [], problemas_midia: ["Mão deformada."] });
    expect(await rodar("revisao")).toMatchObject({ status: "midia", midia_caminho: null });
    expect(e.arm.apagar).toHaveBeenCalledWith(["c/p/a.jpg"]);
    expect(await rodar("revisao", { midia_ia: false })).toMatchObject({ status: "aprovacao", midia_caminho: "c/p/a.jpg" });
  });
  it("falha passageira tenta de novo mais tarde; na terceira para e mostra o motivo", async () => {
    e.agentes.escrever.mockRejectedValue(new Error("rede"));
    expect((await rodar("redacao")).status).toBe("redacao");
    expect(await rodar("redacao", { tentativas: 3 })).toMatchObject({ status: "falhou", erro: "Falha inesperada no sistema." });
  });
  it("banco sem a migration 0030: fica quieto", async () => {
    e.semana = { message: "Could not find the function in the schema cache" };
    expect(await processarMarketing()).toBe(0);
  });
});

describe("carrossel", () => {
  const slides = ["Capa", "Dois", "Três"].map((titulo) => ({ titulo, texto: "Informação útil" }));
  const c = { formato: "carrossel", slides, midia_caminho: null, midia_ia: false, foto_capa: null };
  let n = 0;
  beforeEach(async () => {
    n = 0;
    const jpeg = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#888" } }).jpeg().toBuffer();
    e.arm.baixar.mockResolvedValue(jpeg);
    e.arm.guardar.mockImplementation(async () => `c/p/n${++n}`);
    e.agentes.dirigir.mockResolvedValue({ pedido_en: "x", texto_alternativo: "alt nova" });
    web.mockImplementation(async () => json({ steps: [{ type: "model_output", content: [{ type: "image", data: jpeg.toString("base64") }] }] }));
  });
  it("redator escreve as páginas e aproveita a foto da capa que já existe", async () => {
    e.agentes.escreverCarrossel.mockResolvedValue({ legenda: "Nova", hashtags: ["a"], slides });
    expect(await rodar("redacao", { ...c, foto_capa: "c/p/foto", slides: slides.map((s, i) => ({ ...s, caminho: `c/p/v${i}` })) })).toMatchObject({ status: "midia", slides, foto_capa: "c/p/foto" });
    expect(e.arm.apagar).toHaveBeenCalledWith(["c/p/v0", "c/p/v1", "c/p/v2"]);
  });
  it("gera uma foto só, guarda antes de desenhar e a primeira página vira a capa", async () => {
    expect(await rodar("midia", c)).toMatchObject({ status: "revisao", foto_capa: "c/p/n1", midia_caminho: "c/p/n2", midia_ia: true, slides: [{ titulo: "Capa", caminho: "c/p/n2" }, { caminho: "c/p/n3" }, { caminho: "c/p/n4" }] });
    expect(web).toHaveBeenCalledTimes(1);
    expect(e.gravacoes.find((g) => g.v.foto_capa)?.v).not.toHaveProperty("status");
  });
  it("com foto já guardada, não paga outra", async () => {
    expect((await rodar("midia", { ...c, foto_capa: "c/p/foto", midia_ia: true })).status).toBe("revisao");
    expect(web).not.toHaveBeenCalled();
  });
  it("sem chave do Gemini, sem saldo ou com o gerador recusando, sai com a capa só de texto", async () => {
    const pronto = { status: "revisao", foto_capa: null, midia_ia: false, midia_caminho: "c/p/n1" };
    e.gemini = null;
    expect(await rodar("midia", c)).toMatchObject(pronto);
    e.gemini = "k";
    e.gastar = false;
    n = 0;
    expect(await rodar("midia", c)).toMatchObject(pronto);
    e.gastar = true;
    n = 0;
    web.mockResolvedValueOnce(json({}, 403));
    expect(await rodar("midia", c)).toMatchObject(pronto);
    expect(web).toHaveBeenCalledTimes(1);
  });
  describe("fotos pedidas para as páginas", () => {
    const cinco = ["Capa", "Dois", "Três", "Quatro", "Cinco"].map((titulo, i) => ({ titulo, texto: "Informação útil", caminho: `c/p/v${i}`, ...(i ? { pedir_foto: true } : {}) }));
    const pedido = { ...c, slides: cinco, foto_capa: "c/p/capa", midia_propria: true, midia_caminho: "c/p/v0", refacoes: 1 };
    const seguir = () => rodar("midia", { ...e.post, tentativas: 1 });
    beforeEach(() => e.agentes.fotografar.mockResolvedValue({ fotos: [2, 3, 4, 5].map((pagina) => ({ pagina, pedido_en: `scene ${pagina}`, texto_alternativo: "alt" })) }));
    it("descreve, gera de 3 em 3 guardando o que pagou, e só então redesenha; a capa e o texto ficam", async () => {
      expect((await rodar("midia", pedido)).status).toBe("midia");
      expect(e.agentes.fotografar.mock.calls[0][3]).toEqual([2, 3, 4, 5]);
      expect(web).not.toHaveBeenCalled();
      let p = await seguir();
      expect(web).toHaveBeenCalledTimes(3);
      expect(p.slides?.map((s) => Boolean(s.foto))).toEqual([false, true, true, true, false]);
      await seguir();
      expect(web).toHaveBeenCalledTimes(4);
      p = await seguir();
      expect(web).toHaveBeenCalledTimes(4);
      expect(p).toMatchObject({ status: "revisao", foto_capa: "c/p/capa", midia_ia: true });
      expect(p.slides?.slice(1).every((s) => s.foto && s.caminho && !s.pedir_foto && !s.pedido_foto && !s.falha_foto)).toBe(true);
      expect(p.slides?.map((s) => s.titulo)).toEqual(cinco.map((s) => s.titulo));
      expect(e.arm.apagar).toHaveBeenLastCalledWith(["c/p/v0", "c/p/v1", "c/p/v2", "c/p/v3", "c/p/v4"]);
    });
    it("sai da fila antes de gerar, para nunca pagar duas vezes", async () => {
      await rodar("midia", pedido);
      web.mockImplementationOnce(async () => {
        expect((e.post.slides as { pedir_foto?: boolean }[]).filter((s) => s.pedir_foto)).toHaveLength(1);
        return json({}, 500);
      });
      await seguir();
      expect(web).toHaveBeenCalledTimes(3);
    });
    it("se nenhuma sai, para de tentar, diz o motivo em cada página e mantém a foto antiga", async () => {
      await rodar("midia", { ...pedido, slides: cinco.map((s, i) => (i === 1 ? { ...s, foto: "c/p/antiga" } : s)) });
      web.mockImplementation(async () => json({}, 403));
      const p = await seguir();
      expect(web).toHaveBeenCalledTimes(3);
      expect(p.slides?.slice(1).every((s) => s.falha_foto?.includes("pagamento") && !s.pedir_foto)).toBe(true);
      expect(p.slides?.[1].foto).toBe("c/p/antiga");
      expect((await seguir()).status).toBe("revisao");
    });
    it("teto do mês ou chave faltando: avisa e não gera", async () => {
      e.gemini = null;
      expect((await rodar("midia", pedido)).slides?.[1].falha_foto).toMatch(/chave do Gemini/);
      e.gemini = "k";
      await rodar("midia", pedido);
      e.gastar = false;
      expect((await seguir()).slides?.[4].falha_foto).toMatch(/limite de gasto/);
      expect(web).not.toHaveBeenCalled();
    });
    it("a capa marcada troca a foto_capa e apaga a antiga", async () => {
      e.agentes.fotografar.mockResolvedValue({ fotos: [{ pagina: 1, pedido_en: "x", texto_alternativo: "capa nova" }] });
      await rodar("midia", { ...pedido, slides: slides.map((s, i) => (i ? s : { ...s, pedir_foto: true })) });
      expect(await seguir()).toMatchObject({ foto_capa: "c/p/n1", texto_alt: "capa nova", midia_ia: true });
      expect(e.arm.apagar).toHaveBeenLastCalledWith(["c/p/capa"]);
    });
    it("reescrever o texto ou ouvir uma crítica do revisor não perde as fotos pagas", async () => {
      const comFotos = slides.map((s, i) => ({ ...s, caminho: `c/p/v${i}`, ...(i ? { foto: `c/p/f${i}` } : {}) }));
      e.agentes.escreverCarrossel.mockResolvedValue({ legenda: "Nova", hashtags: ["a"], slides });
      expect((await rodar("redacao", { ...c, slides: comFotos })).slides?.map((s) => s.foto)).toEqual([undefined, "c/p/f1", "c/p/f2"]);
      expect(e.arm.apagar).toHaveBeenLastCalledWith(["c/p/v0", "c/p/v1", "c/p/v2"]);
      e.agentes.revisar.mockResolvedValue({ problemas_texto: [], problemas_midia: ["Mão deformada."] });
      expect(await rodar("revisao", { ...c, midia_ia: true, midia_caminho: "c/p/v0", slides: comFotos })).toMatchObject({ status: "aprovacao", slides: comFotos });
    });
  });
  it("se a pessoa descartou no meio, os arquivos novos são apagados", async () => {
    e.reservaValida = false;
    await rodar("midia", { ...c, midia_propria: true });
    expect(e.arm.apagar).toHaveBeenCalledWith(["c/p/n1", "c/p/n2", "c/p/n3"]);
  });
  it("foto da capa ruim: refaz só a foto e mantém o texto das páginas", async () => {
    e.agentes.revisar.mockResolvedValue({ problemas_texto: [], problemas_midia: ["Mão deformada."] });
    expect(await rodar("revisao", { ...c, midia_ia: true, foto_capa: "c/p/f", midia_caminho: "c/p/0", slides: slides.map((s, i) => ({ ...s, caminho: `c/p/${i}` })) })).toMatchObject({ status: "midia", foto_capa: null, midia_caminho: null, slides });
    expect(e.arm.apagar).toHaveBeenCalledWith(["c/p/0", "c/p/f", "c/p/1", "c/p/2"]);
  });
  it("publica no formato da Meta: páginas prontas primeiro; o rótulo de IA só no conjunto", async () => {
    let id = 0;
    web.mockImplementation(async (u) => (u.includes("status_code") ? json({ status_code: "FINISHED" }) : json({ id: `k${++id}` })));
    expect(await rodar("agendado", { ...c, midia_ia: true, midia_caminho: "c/p/0", slides: slides.map((s, i) => ({ ...s, caminho: `c/p/${i}` })) })).toMatchObject({ status: "publicando", container_id: "k4" });
    const corpos = web.mock.calls.filter(([, i]) => i?.body).map(([, i]) => JSON.parse(String(i?.body)));
    expect(corpos).toHaveLength(4);
    expect(corpos[0]).toEqual({ image_url: "https://x.supabase.co/a.jpg", is_carousel_item: true, alt_text: "Capa. Informação útil" });
    expect(corpos[3]).toEqual({ media_type: "CAROUSEL", children: "k1,k2,k3", caption: "Texto final", is_ai_generated: true });
    expect(pedidos("media_publish")).toHaveLength(0);
  });
});

describe("conversa", () => {
  const ctx = { clinica: { nome: "Clínica", ramo: null, cidade: null }, config: { publico: "", tom: "", objetivos: "", evitar: "" }, servicos: [], profissionais: [], recentes: [], analise: null } as never;
  const falar = (...rodadas: Rodada[]) => {
    let vista: EntradaIa | undefined;
    return { vista: () => vista!, r: conversar({} as never, ctx, "redator", [{ role: "user", content: "oi" }], [{ mime: "image/jpeg", base64: "QQ" }], (_, x) => { vista = x; return { rodada: async () => rodadas.shift()! }; }) };
  };
  it("dúvida volta em texto, com as regras de saúde nas instruções", async () => {
    const f = falar({ texto: " Use um gancho. ", chamadas: null });
    expect(await f.r).toEqual({ mensagem: "Use um gancho.", proposta: null });
    expect(f.vista().estavel).toContain("Regras de publicidade em saúde");
    expect(f.vista().anexos).toEqual([{ mime: "image/jpeg", base64: "QQ" }]);
    expect(f.vista().historico).toEqual([{ role: "user", content: "oi" }]);
  });
  it("o que não pode ser publicado não é recusado: vira proposta de uso interno, com o aviso", async () => {
    const f = falar({ texto: null, chamadas: [{ id: "1", nome: "propor_post", args: { mensagem: "Não pode ser publicado; fica no acervo.", tema: "Antes e depois da postura", formato: "imagem", usar_foto: true, interno: true, montagem: true, instrucao: "" } }] });
    expect((await f.r).proposta).toMatchObject({ interno: true, montagem: true });
    expect(f.vista().estavel).toContain("NÃO recuse");
    expect(f.vista().estavel).toContain("nunca simule resultado");
  });
  it("pedido de criação vira proposta validada, sem gravar nem gastar", async () => {
    const boa = { mensagem: "Que tal?", tema: "Mitos da escovação", formato: "carrossel", usar_foto: true, instrucao: "" };
    const chamada = (args: unknown): Rodada => ({ texto: null, chamadas: [{ id: "1", nome: "propor_post", args }] });
    expect(await falar(chamada({ ...boa, formato: "story" }), chamada(boa)).r).toEqual({ mensagem: "Que tal?", proposta: { tema: boa.tema, formato: "carrossel", usar_foto: true, interno: false, montagem: false, instrucao: "" } });
    expect(e.gravacoes).toHaveLength(0);
    expect(web).not.toHaveBeenCalled();
    await expect(falar(chamada({}), chamada({})).r).rejects.toThrow(/não conseguiu/);
  });
});

describe("agentes", () => {
  it("resposta fora do formato volta com o erro e é aceita quando corrigida; nunca passa sem validar", async () => {
    const { escrever } = await vi.importActual<typeof import("@/modules/marketing/agentes")>("@/modules/marketing/agentes");
    const ctx = { clinica: { nome: "Clínica", ramo: null, cidade: null }, config: { publico: "", tom: "", objetivos: "", evitar: "" }, servicos: [], profissionais: [], recentes: [], analise: null } as never;
    const boa = { legenda: "Uma legenda com tamanho bom.", hashtags: ["a", "b", "c"] };
    const vistos: unknown[] = [];
    const sessao = (...args: unknown[]) => (): SessaoIa => ({ rodada: async (r) => { vistos.push(r); return { texto: null, chamadas: [{ id: "1", nome: "entregar_legenda", args: args.shift() }] }; } });
    expect(await escrever({} as never, ctx, base as never, sessao({ legenda: "x" }, boa))).toEqual(boa);
    expect(vistos[1]).toMatchObject([{ erro: true }]);
    await expect(escrever({} as never, ctx, base as never, sessao({}, {}))).rejects.toThrow(/formato/);
  });
  it("a imagem chega aos dois provedores junto com a pergunta", async () => {
    const entrada: EntradaIa = { estavel: "a", variavel: "b", historico: [{ role: "user", content: "olhe" }], ferramentas: [], anexos: [{ mime: "image/jpeg", base64: "QUJD" }, { mime: "image/jpeg", base64: "REVG" }] };
    const create = vi.fn(async () => ({ stop_reason: "end_turn", content: [] }));
    await sessaoClaude({ provedor: "claude", modelo: "m", chave: "k" }, entrada, { beta: { messages: { create } } } as unknown as ClienteClaude).rodada(null, 1000);
    expect((create.mock.calls as unknown[][])[0][0]).toMatchObject({ messages: [{ role: "user", content: [{ type: "image", source: { data: "QUJD" } }, { type: "image", source: { data: "REVG" } }, { type: "text", text: "olhe" }] }] });
    web.mockResolvedValueOnce(json({ candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "ok" }] } }] }));
    await sessaoGemini({ provedor: "gemini", modelo: "m", chave: "k" }, entrada).rodada(null, 10_000);
    expect(JSON.parse(String(web.mock.calls[0][1]?.body)).contents).toEqual([{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: "QUJD" } }, { inlineData: { mimeType: "image/jpeg", data: "REVG" } }, { text: "olhe" }] }]);
  });
});

describe("gerador de mídia", () => {
  const passos = (content: unknown[]) => json({ status: "completed", steps: [{ type: "thought", content: [{ type: "thought" }] }, { type: "model_output", content }] });
  it("imagem: pede 4:5 em JPEG e lê o resultado", async () => {
    web.mockResolvedValueOnce(passos([{ type: "image", data: Buffer.from("img").toString("base64") }]));
    expect((await gerarMidia("chave", "imagem", "a room")).toString()).toBe("img");
    const [url, init] = web.mock.calls[0];
    expect(url).not.toContain("chave");
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: "gemini-nano-banana-3", store: false, response_format: { type: "image", aspect_ratio: "4:5" } });
  });
  it("vídeo: espera ficar pronto e baixa só do Google, mesmo que o endereço devolvido seja outro", async () => {
    web.mockResolvedValueOnce(passos([{ type: "video", uri: "https://outro.com/v1beta/files/abc-1:download?alt=media" }])).mockResolvedValueOnce(json({ state: "PROCESSING" })).mockResolvedValueOnce(json({ state: "ACTIVE" })).mockResolvedValueOnce(new Response("mp4"));
    expect((await gerarMidia("chave", "reel", "a room", 1)).toString()).toBe("mp4");
    expect(web.mock.calls.every(([u]) => u.startsWith("https://generativelanguage.googleapis.com/"))).toBe(true);
  });
  it("barrado pelo filtro ou erro: explica e não repete a cobrança", async () => {
    web.mockResolvedValueOnce(passos([{ type: "text" }]));
    await expect(gerarMidia("k", "imagem", "x")).rejects.toThrow(/filtro/);
    web.mockResolvedValueOnce(json({}, 503));
    await expect(gerarMidia("k", "imagem", "x")).rejects.toThrow(/503/);
    expect(web).toHaveBeenCalledTimes(2);
  });
  it("toda imagem sai em JPEG dentro da proporção do Instagram", async () => {
    for (const [width, height] of [[895, 1120], [600, 2000], [3000, 500], [1000, 1000]]) {
      const m = await sharp(await normalizarImagem(await sharp({ create: { width, height, channels: 4, background: "#0f08" } }).png().toBuffer())).metadata();
      expect(m.format).toBe("jpeg");
      expect(m.width! / m.height!).toBeGreaterThanOrEqual(0.8);
      expect(m.width! / m.height!).toBeLessThanOrEqual(1.91);
    }
  });
});

it("conta: aceita os dois formatos de resposta e confere a permissão de publicar", async () => {
  web.mockResolvedValueOnce(json({ data: [{ user_id: "5", username: "a" }] })).mockResolvedValueOnce(json({ data: [] }));
  expect(await conferirConta("t")).toEqual({ id: "5", usuario: "a" });
  web.mockResolvedValueOnce(json({ user_id: 6, username: "b" })).mockResolvedValueOnce(json({ error: { code: 10, message: "no" } }, 403));
  await expect(conferirConta("t")).rejects.toThrow(/permissão/);
});
it("resultado que o Instagram não informou fica ausente, não vira zero", async () => {
  web.mockResolvedValueOnce(json({ data: [{ name: "views", values: [{ value: 0 }] }, { name: "saved", total_value: { value: 3 } }, { name: "reach", values: [] }] }));
  expect(await lerMetricas("t", "1", "imagem")).toEqual({ views: 0, saved: 3 });
});
it("texto: hashtags limpas e limites do Instagram", () => {
  expect(normalizarHashtags("#Saúde, #saúde sorriso-bonito #123")).toEqual(["#Saúde", "#sorrisobonito"]);
  expect(montarTexto(" a ", "Dra. Ana", ["#x"])).toBe("a\n\nDra. Ana\n\n#x");
  expect(problemaNoTexto("a".repeat(2201))).toMatch(/2\.200/);
  expect(problemaNoTexto("#a ".repeat(31))).toMatch(/hashtags/);
  expect(problemaNoTexto("ok contato@clinica.com")).toBeNull();
});
it("arquivo reconhecido pelo conteúdo", () => {
  const b = (s: string) => Uint8Array.from(Buffer.from(s, "latin1"));
  expect(reconhecerMidia(b("\0\0\0\x18ftypisom0000"))).toBe("video/mp4");
  expect(reconhecerMidia(b("\0\0\0\x18ftypqt  0000"))).toBe("video/quicktime");
  expect(reconhecerMidia(b("\0\0\0\x18ftypheic0000"))).toBeNull();
  expect(reconhecerMidia(b("<html>aaaaaaaaaa"))).toBeNull();
});
