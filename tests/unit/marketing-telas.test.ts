import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const e = vi.hoisted(() => ({ papel: "admin", ia: null as object | null, tabelas: {} as Record<string, { data?: unknown; error?: unknown }>, caminho: "/campanhas/equipe" }));
function banco() { return {
  from: (t: string) => {
    const r = { data: null, error: null, ...e.tabelas[t] };
    const p: unknown = new Proxy({}, { get: (_, k) => (k === "then" ? (ok: (v: unknown) => unknown) => ok(r) : k === "maybeSingle" ? async () => ({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }) : () => p) });
    return p;
  },
}; }
vi.mock("@/lib/supabase/server", () => ({ criarClienteServidor: async () => banco() }));
vi.mock("@/lib/supabase/admin", () => ({ criarClienteAdmin: () => banco() }));
vi.mock("@/lib/auth/sessao", () => ({ obterPerfil: async () => (e.papel ? { clinicaId: "c", papel: e.papel } : null), exigirPerfil: async () => ({ clinicaId: "c", papel: e.papel, fusoHorario: "America/Sao_Paulo" }) }));
vi.mock("@/modules/agente/dados", () => ({ iaDaClinica: async () => e.ia, chavesSalvas: async () => ({ chaves: {} }) }));
vi.mock("@/modules/marketing/dados", () => ({ gastoDoMes: async () => 1.5 }));
vi.mock("@/modules/marketing/armazenamento", () => ({ enderecoDeLeitura: async (c: string) => `https://x/${c}`, enderecosDeLeitura: async () => ({ "a.jpg": "https://x/a.jpg", "v.mp4": "https://x/v.mp4" }) }));
vi.mock("@/modules/marketing/actions", () => Object.fromEntries(["aprovarPost", "confirmarEnvio", "conectarInstagram", "conversarComAgente", "publiqueiPost", "salvarPaginas", "criarPost", "descartarPost", "desconectarInstagram", "editarPost", "fotosDasPaginas", "pedirAnalise", "pedirPlano", "prepararEnvio", "refazerPost", "salvarChaveGemini", "salvarConfigMarketing"].map((n) => [n, async () => ({})])));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), usePathname: () => e.caminho, notFound: () => { throw new Error("404"); }, redirect: () => undefined }));

import { AbasCampanhas } from "@/app/(painel)/campanhas/abas-campanhas";
import Post from "@/app/(painel)/campanhas/equipe/[id]/page";
import Configurar from "@/app/(painel)/campanhas/equipe/configurar/page";
import Equipe from "@/app/(painel)/campanhas/equipe/page";
import Configuracoes from "@/app/(painel)/configuracoes/page";
import Instagram from "@/app/(painel)/configuracoes/instagram/page";
import { GET as baixar } from "@/app/(painel)/campanhas/equipe/[id]/baixar/route";
import Resultados from "@/app/(painel)/campanhas/equipe/resultados/page";

const ID = "00000000-0000-4000-8000-000000000001";
const post = { id: ID, status: "aprovacao", formato: "imagem", tema: "Gengiva que sangra", legenda: "Texto da legenda", hashtags: ["#gengiva"], texto_alt: "Escova", midia_caminho: "a.jpg", midia_mime: "image/jpeg", midia_ia: true, parecer: { aprovado: false, problemas: ["Promete resultado."], viuMidia: true }, versao: 3, publicar_em: "2030-01-02T15:00:00Z", aprovado_em: null, publicado_em: null, erro: null, texto_final: null, permalink: null };
const html = async (n: ReactNode | Promise<ReactNode>) => renderToStaticMarkup(await n);
const sp = (v = {}) => Promise.resolve(v);
const abrirPost = () => html(Post({ params: Promise.resolve({ id: ID }), searchParams: sp() }));

beforeEach(() => {
  e.papel = "admin";
  e.ia = null;
  e.tabelas = {
    marketing_instagram: { data: null },
    marketing_config: { data: { posts_semana: 3, gerar_midia: true, assinatura: "Dra. Ana · CRO 1", limite_mensal_usd: 10 } },
    marketing_posts: { data: [post, { ...post, id: "2", status: "publicado", formato: "reel", tema: "Reel publicado", midia_caminho: "v.mp4", midia_mime: "video/mp4", publicado_em: "2026-12-20T15:00:00Z", metricas: { views: 1200 } }] },
    marketing_atividades: { data: [{ id: 1, agente: "redator", texto: "Escreveu a legenda", ok: true, created_at: "2026-12-20T15:00:00Z" }] },
    marketing_pedidos: { data: [{ tipo: "analise", status: "feito", created_at: "2026-12-20T15:00:00Z", resultado: { resumo: "Resumo da semana", funcionou: ["Dicas"], melhorar: [], proximos: ["Mais Reels"] } }] },
  };
});

it("equipe: agentes, passos que faltam, post esperando decisão com o alerta do revisor e a mídia", async () => {
  const h = await html(Equipe({ searchParams: sp() }));
  for (const x of ["Estrategista", "Diretor de arte e vídeo", "Para a equipe ficar completa", "Conectar o Instagram, para publicar sozinho", "Esperando a sua decisão", "Promete resultado.", "https://x/a.jpg", "<video", "Planejar a semana"]) expect(h).toContain(x);
});
it("atendente vê, mas não recebe formulários de pedir nem de aprovar", async () => {
  e.papel = "atendente";
  expect(await html(Equipe({ searchParams: sp() }))).not.toContain("<form");
  const h = await abrirPost();
  expect(h).toContain("Texto da legenda");
  expect(h).not.toContain("<form");
});
it("banco sem a migration: explica o que rodar", async () => {
  e.tabelas.marketing_config = { error: { message: "schema cache" } };
  expect(await html(Equipe({ searchParams: sp() }))).toContain("atualizar-0030-e-0031.sql");
});
it("sem Instagram e sem configuração: conversa, pedidos e os três formatos continuam disponíveis", async () => {
  e.ia = {};
  e.tabelas = {};
  const h = await html(Equipe({ searchParams: sp() }));
  for (const x of ["Converse com a equipe", "Mensagem para Estrategista", "Anexar imagens", "Planejar a semana", 'value="carrossel"', 'value="reel"', "opcional: sem ele"]) expect(h).toContain(x);
  e.papel = "atendente";
  expect(await html(Equipe({ searchParams: sp() }))).not.toContain("Converse com a equipe");
});
it("post sem Instagram: baixar, copiar e “já publiquei” no lugar de aprovar; carrossel mostra as páginas", async () => {
  let h = await abrirPost();
  for (const x of ["Baixar imagem", `/campanhas/equipe/${ID}/baixar?pagina=1`, "Copiar texto", "Já publiquei"]) expect(h).toContain(x);
  expect(h).not.toContain("Aprovar e agendar");
  e.tabelas.marketing_posts = { data: { ...post, formato: "carrossel", slides: [{ titulo: "Capa boa", texto: "", caminho: "a.jpg" }, { titulo: "Segunda", texto: "Olá", caminho: "b.jpg" }] } };
  h = await abrirPost();
  for (const x of ["Páginas do carrossel", "Capa boa", "Segunda", "Baixar as 2 páginas", "Baixar página 2", "Usar a minha foto na capa", "Fotos das páginas", "Criar foto com IA", "US$ 0,06"]) expect(h).toContain(x);
  expect(h).toMatch(/checked="" name="pagina" value="1"|name="pagina"[^>]*checked=""[^>]*value="1"/); // só a página sem foto vem marcada
  expect(h.match(/checked=""/g)).toHaveLength(1);
  e.tabelas.marketing_config = {};
  for (const ig of [null, { usuario: "clinica", erro: null }]) {
    e.tabelas.marketing_instagram = { data: ig };
    h = await abrirPost();
    for (const x of ["Falta a identificação do profissional", "Aprovar mesmo assim"]) expect(h).toContain(x);
    expect(h).toMatch(ig ? /<button[^>]*disabled=""[^>]*>Aprovar e agendar/ : /<button[^>]*disabled=""[^>]*>Já publiquei/); // começa desmarcada
    expect(h).not.toContain('name="ciente"');
  }
});
it("baixar: cartões têm o botão; o arquivo sai com nome do tema, só para quem pode e só se existir", async () => {
  const h = await html(Equipe({ searchParams: sp() }));
  for (const x of ["Baixar imagem", "Baixar vídeo"]) expect(h).toContain(x);
  const web = vi.fn(async () => new Response("arquivo"));
  vi.stubGlobal("fetch", web);
  const pegar = (q = "", id = ID) => baixar(new Request(`http://x/a${q}`), { params: Promise.resolve({ id }) });
  e.tabelas.marketing_posts = { data: post };
  let r = await pegar();
  expect(r.headers.get("content-disposition")).toBe('attachment; filename="gengiva-que-sangra.jpg"');
  expect(await r.text()).toBe("arquivo");
  e.tabelas.marketing_posts = { data: { ...post, formato: "carrossel", tema: "Ação!", slides: [{ caminho: "a.jpg" }, { caminho: "b.jpg" }] } };
  r = await pegar("?pagina=2");
  expect(r.headers.get("content-disposition")).toBe('attachment; filename="acao-02.jpg"');
  expect(web).toHaveBeenLastCalledWith("https://x/b.jpg", expect.anything());
  for (const q of ["?pagina=3", "?pagina=0", "?pagina=x"]) expect((await pegar(q)).status).toBe(404);
  expect((await pegar("", "nada")).status).toBe(404);
  for (const papel of ["", "profissional", "financeiro"]) {
    e.papel = papel;
    expect((await pegar()).status).toBe(403);
  }
  vi.unstubAllGlobals();
});
it("post: mostra o texto final com a identificação, no fuso da clínica, e trava a aprovação sem mídia", async () => {
  e.tabelas.marketing_instagram = { data: { usuario: "clinica", erro: null } };
  const h = await abrirPost();
  expect(h).toContain("Dra. Ana · CRO 1");
  expect(h).not.toContain("Aprovar mesmo assim");
  expect(h).toContain('value="2030-01-02T12:00"');
  e.tabelas.marketing_posts = { data: { ...post, midia_caminho: null } };
  expect(await abrirPost()).toMatch(/<button[^>]*disabled=""[^>]*>Aprovar e agendar/);
});
it("resultados: número informado e traço para o que falta", async () => {
  const h = await html(Resultados());
  for (const x of ["1.200", "—", "Resumo da semana", "Mais Reels"]) expect(h).toContain(x);
});
it("configurar abre vazio e preenchido", async () => {
  expect(await html(Configurar({ searchParams: sp() }))).toContain("US$ 1,50");
  e.tabelas = { marketing_instagram: { data: { usuario: "clinica", expira_em: "2027-02-01T00:00:00Z", erro: null } } };
  const h = await html(Configurar({ searchParams: sp() }));
  expect(h).toContain("@clinica");
  expect(h).toContain('href="/configuracoes/instagram"');
  expect(h).not.toContain('name="token"');
});
it("instagram nas configurações: atalho no menu, conectar, conta conectada, acesso vencido e banco sem a migration", async () => {
  expect(await html(Configuracoes())).toContain('href="/configuracoes/instagram"');
  const abrir = () => html(Instagram({ searchParams: sp() }));
  let h = await abrir();
  for (const x of ["Generate token", 'name="token"']) expect(h).toContain(x);
  expect(h).not.toContain("Desconectar");
  e.tabelas = { marketing_instagram: { data: { usuario: "clinica", expira_em: "2027-02-01T12:00:00Z", erro: null } } };
  h = await abrir();
  for (const x of ["@clinica", "01/02/2027", "Desconectar"]) expect(h).toContain(x);
  e.tabelas = { marketing_instagram: { data: { usuario: "clinica", expira_em: "2027-02-01T12:00:00Z", erro: "O acesso venceu." } } };
  h = await abrir();
  for (const x of ["Precisa reconectar", "O acesso venceu."]) expect(h).toContain(x);
  e.tabelas = { marketing_instagram: { error: { message: "schema cache" } } };
  h = await abrir();
  expect(h).toContain("atualizar-0030-e-0031.sql");
  expect(h).not.toContain('name="token"');
});
it("abas: só uma ativa, também em nova campanha e dentro de um post", () => {
  for (const [c, aba] of [["/campanhas/nova", "WhatsApp"], [`/campanhas/equipe/${ID}`, "Equipe de marketing"], ["/campanhas/equipe/resultados", "Resultados"]]) {
    e.caminho = c;
    const ativas = [...renderToStaticMarkup(AbasCampanhas({ admin: true })).matchAll(/<a[^>]*aria-current="page"[^>]*>([^<]+)/g)].map((m) => m[1]);
    expect(ativas).toEqual([aba]);
  }
  expect(renderToStaticMarkup(AbasCampanhas({ admin: false }))).not.toContain("Configurar equipe");
});
it("acervo interno: aviso e download, sem nenhum caminho para publicar", async () => {
  e.tabelas.marketing_posts = { data: { ...post, objetivo: "Acervo interno da clínica: não publicar" } };
  for (const ig of [null, { usuario: "clinica", erro: null }]) {
    e.tabelas.marketing_instagram = { data: ig };
    const h = await abrirPost();
    for (const x of ["não será publicado", "Baixar imagem", "Texto da legenda"]) expect(h).toContain(x);
    for (const x of ["Já publiquei", "Aprovar e agendar", "Copiar texto"]) expect(h).not.toContain(x);
  }
});
