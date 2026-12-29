import { describe, expect, it } from "vitest";
import { montarArquivo, montarScript } from "@/modules/widget/script";

const script = montarScript({ url: "https://x.supabase.co/", chavePublica: "pub", codigo: "abc" });
const DADOS = {
  clinica: "Aura",
  pedidos: { total: 2, itens: [{ nome: "Ana", texto: "Botox", desde: new Date(Date.now() - 5 * 60_000).toISOString() }, { nome: "Rui", texto: "Limpeza", desde: new Date(Date.now() - 3 * 3_600_000).toISOString() }] },
  cancelados: { total: 1, itens: [{ nome: "Bia", texto: "Peeling", quando: "28/12 15:00", por: "pelo cliente" }] },
};

/** Imita só o que o Scriptable oferece: chamar algo que não existe quebra o teste. */
async function rodar(familia: string | null, resposta: { status: number; corpo: unknown } | Error, disco: Record<string, string> = {}) {
  const textos: string[] = [];
  const pedidos: { url: string; body?: string }[] = [];
  const pilha = (): Record<string, unknown> => ({
    addText: (t: unknown) => {
      if (typeof t !== "string") throw new Error("addText só aceita texto");
      textos.push(t);
      return { centerAlignText: () => {} };
    },
    addImage: (i: unknown) => {
      if (!i) throw new Error("sem imagem");
      return {};
    },
    addSpacer: () => {}, addStack: pilha, layoutVertically: () => {}, centerAlignContent: () => {}, topAlignContent: () => {}, setPadding: () => {},
  });
  let mostrado: unknown;
  class Color { constructor(public hex: string) { if (!/^#[0-9A-F]{6}$/i.test(hex)) throw new Error(`cor ${hex}`); } }
  class Size { constructor(l: number, a: number) { if (!(l > 0 && a > 0)) throw new Error("tamanho inválido"); } }
  class Point {}
  class LinearGradient {}
  const abertos: string[] = [];
  let html = "";
  class WebView {
    shouldAllowRequest!: (p: { url: string }) => boolean;
    async loadHTML(h: string) { html = h; }
    async present(cheia: boolean) {
      mostrado = cheia;
      expect(this.shouldAllowRequest({ url: "about:blank" })).toBe(true);
      expect(this.shouldAllowRequest({ url: "whatsapp://send" })).toBe(false);
    }
  }
  class Pedido {
    body?: string; response?: { statusCode: number };
    constructor(public url: string) { pedidos.push(this); }
    async loadJSON() {
      if (resposta instanceof Error) throw resposta;
      this.response = { statusCode: resposta.status };
      return resposta.corpo;
    }
  }
  const fonte = () => ({});
  const ambiente = {
    config: { widgetFamily: familia, runsInWidget: familia !== null }, Color, Size, Point, LinearGradient, WebView, Request: Pedido,
    Device: { screenSize: () => ({ width: 375, height: 667 }) }, URLScheme: { forRunningScript: () => "scriptable:///run" }, Safari: { open: (u: string) => { abertos.push(u); } },
    SFSymbol: { named: () => ({ image: {}, applySemiboldWeight: () => {} }) },
    ListWidget: function () { return pilha(); },
    Font: { systemFont: fonte, semiboldSystemFont: fonte, boldSystemFont: fonte },
    Script: { setWidget: (w: unknown) => { mostrado = w; }, complete: () => {} },
    FileManager: { local: () => ({ joinPath: (a: string, b: string) => `${a}/${b}`, documentsDirectory: () => "d", fileExists: (p: string) => p in disco, remove: (p: string) => { delete disco[p]; }, readString: (p: string) => disco[p], writeString: (p: string, t: string) => { disco[p] = t; } }) },
  };
  const Async = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...a: unknown[]) => Promise<void>;
  await new Async(...Object.keys(ambiente), script)(...Object.values(ambiente));
  expect(mostrado).toBeTruthy();
  return { tela: textos.join(" | "), html, abertos, pedidos, disco };
}

describe("widget do iPhone", () => {
  it("passa pelo WhatsApp sem virar formatação", () => {
    expect(script).not.toMatch(/[*`~]/);
    expect(script).not.toMatch(/^\s*(>|- |\d+\. )/m);
  });
  it("o arquivo para baixar leva o mesmo código", () => {
    expect(JSON.parse(montarArquivo(script))).toMatchObject({ name: "Aura Clinica", script });
  });
  it("mostra pedidos e cancelamentos em cada tamanho", async () => {
    for (const f of ["medium", "large", "extraLarge"]) {
      const { tela, pedidos } = await rodar(f, { status: 200, corpo: DADOS });
      expect(tela).toContain("Ana");
      expect(tela).toMatch(/há 5 min/);
      expect(tela).toMatch(/28\/12 15:00/);
      expect(pedidos[0]).toMatchObject({ url: "https://x.supabase.co/rest/v1/rpc/widget_resumo", body: '{"p_token":"abc"}' });
    }
  });
  it("no grande, cabem quatro linhas e os dois tipos sempre aparecem", async () => {
    const muitos = { total: 9, itens: Array.from({ length: 6 }, (_, n) => ({ nome: `P${n}`, texto: "x", desde: new Date().toISOString() })) };
    const { tela } = await rodar("large", { status: 200, corpo: { ...DADOS, pedidos: muitos } });
    expect(tela).toMatch(/P0.*P1.*P2.*Bia/);
    expect(tela).not.toContain("P3");
    expect((await rodar("small", { status: 200, corpo: DADOS })).tela).toBe("2 | Aguardam | 1 | Cancelados");
  });
  it("ao tocar, abre a tela cheia; nome do cliente não vira código na página", async () => {
    const mau = { total: 1, itens: [{ nome: "<img/src=x>", texto: 'a"b&c', desde: new Date().toISOString() }] };
    const { html, abertos } = await rodar(null, { status: 200, corpo: { ...DADOS, pedidos: mau } });
    expect(html).toContain("&lt;img/src=x&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain("a&quot;b&amp;c");
    expect(html).toContain("28/12 15:00");
    expect(abertos).toEqual(["whatsapp://send"]);
  });
  it("na tela bloqueada não aparece nome de cliente", async () => {
    for (const f of ["accessoryInline", "accessoryCircular", "accessoryRectangular"]) {
      const { tela } = await rodar(f, { status: 200, corpo: DADOS });
      expect(tela).toContain("2");
      expect(tela).not.toMatch(/Ana|Rui|Bia/);
    }
  });
  it("sem nada pendente, diz isso; sem internet, usa a última leitura; desativado, apaga a cópia", async () => {
    const vazio = { total: 0, itens: [] };
    expect((await rodar("medium", { status: 200, corpo: { pedidos: vazio, cancelados: vazio } })).tela).toContain("Nada pendente");
    const { disco } = await rodar("large", { status: 200, corpo: DADOS });
    expect((await rodar("large", new Error("rede"), disco)).tela).toMatch(/Sem conexão, há 0 min.*Ana/);
    expect((await rodar(null, new Error("rede"), disco)).html).toContain("Dados de há 0 min");
    expect((await rodar("large", { status: 200, corpo: null }, disco)).tela).toContain("Acesso desativado");
    expect(Object.keys(disco)).toEqual([]);
    expect((await rodar("small", { status: 500, corpo: {} })).tela).toContain("Sem conexão");
  });
});
