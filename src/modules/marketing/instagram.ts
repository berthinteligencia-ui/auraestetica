import "server-only";
import type { Formato, Metricas } from "./tipos";

/** API oficial do Instagram (Instagram Login), só com fetch. O token vai no cabeçalho e nunca aparece em erros. */
const BASE = "https://graph.instagram.com";
const V = `${BASE}/v27.0`;

export class ErroInstagram extends Error {
  /** status 0 = sem resposta: não dá para saber se o pedido foi executado */
  constructor(mensagem: string, readonly status: number, readonly codigo?: number) {
    super(mensagem);
  }
  get acesso() {
    return this.codigo === 190 || this.status === 401;
  }
  get incerto() {
    return this.status === 0 || this.status >= 500;
  }
}

async function pedir<T>(token: string, url: string, corpo?: Record<string, unknown>): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, {
      method: corpo ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, ...(corpo ? { "Content-Type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new ErroInstagram("O Instagram não respondeu.", 0);
  }
  const j = (await r.json().catch(() => null)) as (T & { error?: { message?: string; code?: number; error_user_msg?: string } }) | null;
  if (r.ok && j && !j.error) return j;
  const codigo = j?.error?.code;
  const detalhe = (j?.error?.error_user_msg ?? j?.error?.message ?? "").replaceAll(token, "…").slice(0, 200);
  if (codigo === 190 || r.status === 401) throw new ErroInstagram("O acesso ao Instagram venceu ou foi retirado. Gere um código novo e conecte de novo.", r.status, codigo);
  if (codigo === 10 || (codigo && codigo >= 200 && codigo < 300)) throw new ErroInstagram(`Falta permissão no aplicativo da Meta. ${detalhe}`.trim(), r.status, codigo);
  // resposta 200 ilegível também é incerta
  throw new ErroInstagram(detalhe ? `O Instagram recusou: ${detalhe}` : `O Instagram respondeu com erro ${r.status}.`, r.ok ? 0 : r.status, codigo);
}

export type Conta = { id: string; usuario: string };

/** Confere o código e a permissão de publicar. */
export async function conferirConta(token: string): Promise<Conta> {
  type Eu = { user_id?: string | number; username?: string };
  const r = await pedir<Eu & { data?: Eu[] }>(token, `${V}/me?fields=user_id,username`);
  const eu = r.data?.[0] ?? r;
  if (!eu.user_id || !eu.username) throw new ErroInstagram("O Instagram não informou a conta. Confira se ela é profissional (Empresa ou Criador).", 400);
  const id = String(eu.user_id);
  await pedir(token, `${V}/${id}/content_publishing_limit`);
  return { id, usuario: eu.username };
}

/** Mais 60 dias. O Instagram só renova códigos com pelo menos 24 h. */
export async function renovarToken(token: string): Promise<{ token: string; expiraEm: Date }> {
  const r = await pedir<{ access_token?: string; expires_in?: number }>(token, `${BASE}/refresh_access_token?${new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token })}`);
  if (!r.access_token || !r.expires_in) throw new ErroInstagram("Resposta inesperada do Instagram.", 502);
  return { token: r.access_token, expiraEm: new Date(Date.now() + r.expires_in * 1000) };
}

const novoContainer = async (token: string, conta: string, corpo: Record<string, unknown>): Promise<string> => {
  const r = await pedir<{ id?: string }>(token, `${V}/${conta}/media`, corpo);
  if (!r.id) throw new ErroInstagram("Resposta inesperada do Instagram.", 502);
  return r.id;
};

export async function criarContainer(token: string, conta: string, p: { formato: Formato; url: string; texto: string; alt: string; ia: boolean; paginas?: { url: string; alt: string }[] }, espera = 3_000): Promise<string> {
  const final = { caption: p.texto, ...(p.ia ? { is_ai_generated: true } : {}) }; // rótulo de conteúdo feito com IA
  if (p.formato === "reel") return novoContainer(token, conta, { media_type: "REELS", video_url: p.url, share_to_feed: true, ...final });
  if (p.formato === "imagem") return novoContainer(token, conta, { image_url: p.url, ...(p.alt ? { alt_text: p.alt } : {}), ...final });
  // carrossel: cada página é preparada sozinha; o rótulo de IA só é aceito no conjunto
  const filhos: string[] = [];
  for (const x of p.paginas ?? []) filhos.push(await novoContainer(token, conta, { image_url: x.url, is_carousel_item: true, alt_text: x.alt.slice(0, 1000) }));
  if (filhos.length < 2) throw new ErroInstagram("O carrossel precisa de pelo menos 2 páginas.", 400);
  const fim = Date.now() + 90_000;
  for (const id of filhos) {
    for (;;) {
      const s = await situacaoContainer(token, id);
      if (s === "FINISHED") break;
      if (s !== "IN_PROGRESS") throw new ErroInstagram("O Instagram não aceitou uma das páginas do carrossel.", 400);
      if (Date.now() > fim) throw new ErroInstagram("O Instagram demorou para preparar as páginas do carrossel.", 0);
      await new Promise((r) => setTimeout(r, espera));
    }
  }
  return novoContainer(token, conta, { media_type: "CAROUSEL", children: filhos.join(","), ...final });
}

export type SituacaoContainer = "EXPIRED" | "ERROR" | "FINISHED" | "IN_PROGRESS" | "PUBLISHED";
export const situacaoContainer = async (token: string, id: string): Promise<SituacaoContainer> => (await pedir<{ status_code: SituacaoContainer }>(token, `${V}/${id}?fields=status_code`)).status_code;

export async function publicarContainer(token: string, conta: string, container: string): Promise<string> {
  const r = await pedir<{ id?: string }>(token, `${V}/${conta}/media_publish`, { creation_id: container });
  if (!r.id) throw new ErroInstagram("Resposta inesperada do Instagram.", 0);
  return r.id;
}

export const linkDaMidia = async (token: string, id: string): Promise<string | null> => (await pedir<{ permalink?: string }>(token, `${V}/${id}?fields=permalink`)).permalink ?? null;

/** Encontra um post já publicado quando a resposta da publicação se perdeu. */
export async function acharPublicado(token: string, conta: string, texto: string, desde: Date): Promise<{ id: string; permalink: string | null } | null> {
  const r = await pedir<{ data?: { id: string; caption?: string; timestamp?: string; permalink?: string }[] }>(token, `${V}/${conta}/media?fields=id,caption,timestamp,permalink&limit=10`);
  const m = r.data?.find((x) => x.caption?.trim() === texto.trim() && Date.parse(x.timestamp ?? "") >= desde.getTime() - 60_000);
  return m ? { id: m.id, permalink: m.permalink ?? null } : null;
}

const METRICAS: Record<Formato, string> = { imagem: "views,reach,likes,comments,saved,shares", carrossel: "views,reach,likes,comments,saved,shares", reel: "views,reach,likes,comments,saved,shares,ig_reels_avg_watch_time" };

/** O que o Instagram não informa fica ausente (nunca vira zero). */
export async function lerMetricas(token: string, midia: string, formato: Formato): Promise<Metricas> {
  const r = await pedir<{ data?: { name: string; values?: { value?: unknown }[]; total_value?: { value?: unknown } }[] }>(token, `${V}/${midia}/insights?metric=${METRICAS[formato]}`);
  const m: Record<string, number> = {};
  for (const x of r.data ?? []) {
    const v = x.values?.[0]?.value ?? x.total_value?.value;
    if (typeof v === "number" && METRICAS[formato].split(",").includes(x.name)) m[x.name] = v;
  }
  return m;
}
