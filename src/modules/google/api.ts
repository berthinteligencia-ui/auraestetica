import "server-only";
import type { EventoGoogle } from "./eventos";

/** Cliente mínimo da Google Calendar / OAuth, só com fetch (sem SDK). */
const OAUTH = "https://oauth2.googleapis.com";
const CAL = "https://www.googleapis.com/calendar/v3";
export const ESCOPOS = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
];

/** Aplicativo criado pela clínica no Google Cloud (OAuth "Aplicativo da Web"). */
export type CredenciaisGoogle = { clientId: string; clientSecret: string };

export function urlDeRetorno(): string {
  return `${(process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/+$/, "")}/api/google/callback`;
}

export class ErroGoogle extends Error {
  constructor(mensagem: string, readonly status: number, readonly motivo?: string) {
    super(mensagem);
  }
}
/** Refresh token revogado/expirado (ex.: app em modo "Teste" expira em 7 dias): precisa reconectar. */
export class ErroAutorizacaoGoogle extends ErroGoogle {}

async function pedir(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(init.timeoutMs ?? 20_000) });
  } catch {
    throw new ErroGoogle("Não foi possível falar com o Google (tempo esgotado ou sem rede).", 0);
  }
}

async function tokenEndpoint(app: CredenciaisGoogle, corpo: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await pedir(`${OAUTH}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...corpo }),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (json.error === "invalid_grant") throw new ErroAutorizacaoGoogle("A autorização do Google expirou ou foi revogada. Conecte novamente.", res.status, "invalid_grant");
    if (json.error === "invalid_client") throw new ErroGoogle("O Google não reconheceu o ID ou a chave secreta. Copie os dois de novo.", res.status, "invalid_client");
    if (json.error === "redirect_uri_mismatch") throw new ErroGoogle("O endereço de retorno não está cadastrado no Google. Copie o endereço do passo a passo e coloque em “URIs de redirecionamento autorizados”.", res.status, "redirect_uri_mismatch");
    throw new ErroGoogle(`Google recusou a autorização (${String(json.error ?? res.status)}).`, res.status, String(json.error ?? ""));
  }
  return json;
}

/** Com um código inventado, o Google só chega a recusar o CÓDIGO (invalid_grant) se o ID e a chave estiverem certos. */
export async function testarCredenciais(app: CredenciaisGoogle): Promise<void> {
  try {
    await tokenEndpoint(app, { grant_type: "authorization_code", code: "teste-de-credenciais", redirect_uri: urlDeRetorno() });
  } catch (e) {
    if (!(e instanceof ErroAutorizacaoGoogle)) throw e;
  }
}

export const montarUrlDeAutorizacao = (clientId: string, state: string) =>
  `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: urlDeRetorno(),
    response_type: "code",
    scope: ESCOPOS.join(" "),
    access_type: "offline", // devolve o refresh token
    prompt: "consent", // sem isso o Google só entrega o refresh token na 1ª vez
    include_granted_scopes: "false",
    state,
  })}`;

export async function trocarCodigo(app: CredenciaisGoogle, code: string): Promise<{ refreshToken: string | null; accessToken: string }> {
  const j = await tokenEndpoint(app, { grant_type: "authorization_code", code, redirect_uri: urlDeRetorno() });
  // na tela do Google dá para desmarcar as permissões e continuar mesmo assim
  if (typeof j.scope === "string" && ESCOPOS.some((e) => e.startsWith("https://") && !String(j.scope).split(" ").includes(e)))
    throw new ErroGoogle("Faltou permitir o acesso à agenda. Conecte de novo e marque todas as caixinhas na tela do Google.", 403, "escopo");
  return { refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : null, accessToken: String(j.access_token ?? "") };
}

export async function renovarAcesso(app: CredenciaisGoogle, refreshToken: string): Promise<string> {
  const j = await tokenEndpoint(app, { grant_type: "refresh_token", refresh_token: refreshToken });
  if (typeof j.access_token !== "string") throw new ErroGoogle("Resposta inesperada do Google.", 502);
  return j.access_token;
}

export async function revogar(token: string): Promise<void> {
  await pedir(`${OAUTH}/revoke`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) }).catch(() => undefined);
}

export async function emailDaConta(accessToken: string): Promise<string | null> {
  const res = await pedir("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) return null;
  const j = (await res.json().catch(() => ({}))) as { email?: string };
  return j.email ?? null;
}

async function chamar(acesso: string, metodo: string, caminho: string, corpo?: unknown): Promise<Response> {
  const res = await pedir(`${CAL}${caminho}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${acesso}`, Accept: "application/json", ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  });
  if (res.status === 401) throw new ErroAutorizacaoGoogle("O Google recusou o acesso. Conecte novamente.", 401, "unauthorized");
  return res;
}

async function erroDe(res: Response): Promise<ErroGoogle> {
  const j = (await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
  const motivo = j.error?.errors?.[0]?.reason;
  if (motivo === "accessNotConfigured") return new ErroGoogle("Falta ativar a “Google Calendar API” no seu projeto do Google (passo 2). Depois de ativar, espere alguns minutos.", res.status, motivo);
  return new ErroGoogle(j.error?.message ?? `Erro ${res.status} do Google.`, res.status, motivo);
}

export type CalendarioGoogle = { id: string; nome: string; podeEscrever: boolean };

export async function listarCalendarios(acesso: string): Promise<CalendarioGoogle[]> {
  const res = await chamar(acesso, "GET", "/users/me/calendarList?minAccessRole=reader&maxResults=250");
  if (!res.ok) throw await erroDe(res);
  const j = (await res.json()) as { items?: { id: string; summary?: string; summaryOverride?: string; accessRole?: string }[] };
  return (j.items ?? []).map((c) => ({ id: c.id, nome: c.summaryOverride ?? c.summary ?? c.id, podeEscrever: c.accessRole === "owner" || c.accessRole === "writer" }));
}

export type PaginaEventos = { itens: EventoGoogle[]; proximaPagina: string | null; syncToken: string | null; tokenExpirado: boolean };

/** `tokenExpirado` = HTTP 410: o syncToken não vale mais e é preciso refazer a sincronização completa. */
export async function listarEventos(acesso: string, calendario: string, op: { syncToken?: string | null; pageToken?: string | null }): Promise<PaginaEventos> {
  const p = new URLSearchParams({ showDeleted: "true", singleEvents: "false", maxResults: "250" });
  if (op.syncToken) p.set("syncToken", op.syncToken);
  if (op.pageToken) p.set("pageToken", op.pageToken);
  const res = await chamar(acesso, "GET", `/calendars/${encodeURIComponent(calendario)}/events?${p}`);
  if (res.status === 410) return { itens: [], proximaPagina: null, syncToken: null, tokenExpirado: true };
  if (!res.ok) throw await erroDe(res);
  const j = (await res.json()) as { items?: EventoGoogle[]; nextPageToken?: string; nextSyncToken?: string };
  return { itens: j.items ?? [], proximaPagina: j.nextPageToken ?? null, syncToken: j.nextSyncToken ?? null, tokenExpirado: false };
}

export type ResultadoEvento = { id: string; etag: string | null };

/** Insere com id definido por nós. `existe: true` = 409 (o id já existe, mesmo que o evento tenha sido apagado). */
export async function inserirEvento(acesso: string, calendario: string, corpo: { id: string }): Promise<ResultadoEvento | { existe: true }> {
  const res = await chamar(acesso, "POST", `/calendars/${encodeURIComponent(calendario)}/events`, corpo);
  if (res.status === 409) return { existe: true };
  if (!res.ok) throw await erroDe(res);
  const j = (await res.json()) as { id: string; etag?: string };
  return { id: j.id, etag: j.etag ?? null };
}

/** Atualiza (PUT). `null` = o evento não existe mais nessa agenda (404/410). */
export async function atualizarEvento(acesso: string, calendario: string, eventoId: string, corpo: object): Promise<ResultadoEvento | null> {
  const res = await chamar(acesso, "PUT", `/calendars/${encodeURIComponent(calendario)}/events/${encodeURIComponent(eventoId)}`, corpo);
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw await erroDe(res);
  const j = (await res.json()) as { id: string; etag?: string };
  return { id: j.id, etag: j.etag ?? null };
}

/** Remove o evento; já não existir (404/410) conta como sucesso. */
export async function removerEvento(acesso: string, calendario: string, eventoId: string): Promise<void> {
  const res = await chamar(acesso, "DELETE", `/calendars/${encodeURIComponent(calendario)}/events/${encodeURIComponent(eventoId)}`);
  if (res.ok || res.status === 404 || res.status === 410) return;
  throw await erroDe(res);
}
