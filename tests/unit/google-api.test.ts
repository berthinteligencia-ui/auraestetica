import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ESCOPOS, ErroAutorizacaoGoogle, ErroGoogle, atualizarEvento, inserirEvento, listarEventos, montarUrlDeAutorizacao, removerEvento, renovarAcesso, testarCredenciais, trocarCodigo } from "@/modules/google/api";

const APP = { clientId: "id-app", clientSecret: "segredo-app" };
const resposta = (status: number, corpo: unknown = {}) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000/");
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("OAuth", () => {
  it("URL de autorização pede acesso offline + consentimento e leva o state; o segredo do app nunca aparece", () => {
    const u = new URL(montarUrlDeAutorizacao(APP.clientId, "meu-state"));
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("state")).toBe("meu-state");
    expect(u.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/google/callback");
    expect(u.searchParams.get("scope")).toContain("calendar.events");
    expect(u.toString()).not.toContain("segredo-app");
  });

  it("invalid_grant (token revogado/expirado) vira ErroAutorizacaoGoogle", async () => {
    fetchMock.mockResolvedValueOnce(resposta(400, { error: "invalid_grant" }));
    await expect(renovarAcesso(APP, "rt")).rejects.toBeInstanceOf(ErroAutorizacaoGoogle);
  });

  it("outro erro do endpoint de token NÃO é tratado como perda de autorização", async () => {
    fetchMock.mockResolvedValueOnce(resposta(500, { error: "backend_error" }));
    const e = await renovarAcesso(APP, "rt").catch((x) => x);
    expect(e).toBeInstanceOf(ErroGoogle);
    expect(e).not.toBeInstanceOf(ErroAutorizacaoGoogle);
  });

  it("renovar envia grant_type=refresh_token com as credenciais no corpo (não na URL)", async () => {
    fetchMock.mockResolvedValueOnce(resposta(200, { access_token: "at" }));
    expect(await renovarAcesso(APP, "rt-1")).toBe("at");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const corpo = String(init?.body);
    expect(corpo).toContain("grant_type=refresh_token");
    expect(corpo).toContain("refresh_token=rt-1");
    expect(url).not.toContain("rt-1");
  });

  it("trocar código devolve o refresh token (ou null quando o Google não o envia)", async () => {
    fetchMock.mockResolvedValueOnce(resposta(200, { access_token: "at", refresh_token: "rt" }));
    expect(await trocarCodigo(APP, "c")).toEqual({ accessToken: "at", refreshToken: "rt" });
    fetchMock.mockResolvedValueOnce(resposta(200, { access_token: "at" }));
    expect((await trocarCodigo(APP, "c")).refreshToken).toBeNull();
  });
});

describe("credenciais coladas na tela", () => {
  it("código recusado = ID e chave certos; cliente desconhecido ou endereço errado = mensagem clara", async () => {
    fetchMock.mockResolvedValueOnce(resposta(400, { error: "invalid_grant" }));
    await expect(testarCredenciais(APP)).resolves.toBeUndefined();
    expect(String(fetchMock.mock.calls[0][1]?.body)).toContain("client_secret=segredo-app");
    fetchMock.mockResolvedValueOnce(resposta(401, { error: "invalid_client" }));
    await expect(testarCredenciais(APP)).rejects.toThrow(/não reconheceu/);
    fetchMock.mockResolvedValueOnce(resposta(400, { error: "redirect_uri_mismatch" }));
    await expect(testarCredenciais(APP)).rejects.toThrow(/endereço de retorno/);
  });
  it("permissão da agenda desmarcada na tela do Google não vira conexão", async () => {
    fetchMock.mockResolvedValueOnce(resposta(200, { access_token: "at", refresh_token: "rt", scope: "openid https://www.googleapis.com/auth/calendar.events" }));
    await expect(trocarCodigo(APP, "c")).rejects.toThrow(/caixinhas/);
    fetchMock.mockResolvedValueOnce(resposta(200, { access_token: "at", refresh_token: "rt", scope: ESCOPOS.join(" ") }));
    expect((await trocarCodigo(APP, "c")).refreshToken).toBe("rt");
  });
});

describe("Calendar API", () => {
  it("410 Gone na listagem = syncToken vencido (não é erro)", async () => {
    fetchMock.mockResolvedValueOnce(resposta(410, { error: { message: "Gone" } }));
    expect(await listarEventos("at", "cal", { syncToken: "velho" })).toMatchObject({ tokenExpirado: true, itens: [], syncToken: null });
  });

  it("lista com syncToken, showDeleted e sem timeMin (incompatível com syncToken); devolve páginas e o novo token", async () => {
    fetchMock.mockResolvedValueOnce(resposta(200, { items: [{ id: "a" }], nextSyncToken: "novo" }));
    const r = await listarEventos("at", "a@b.com", { syncToken: "tk" });
    expect(r).toMatchObject({ itens: [{ id: "a" }], syncToken: "novo", proximaPagina: null, tokenExpirado: false });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/calendar/v3/calendars/a%40b.com/events");
    expect(url.searchParams.get("syncToken")).toBe("tk");
    expect(url.searchParams.get("showDeleted")).toBe("true");
    expect(url.searchParams.has("timeMin")).toBe(false);
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe("Bearer at");
  });

  it("401 vira erro de autorização; 5xx vira ErroGoogle com o status", async () => {
    fetchMock.mockResolvedValueOnce(resposta(401));
    await expect(listarEventos("at", "c", {})).rejects.toBeInstanceOf(ErroAutorizacaoGoogle);
    fetchMock.mockResolvedValueOnce(resposta(503, { error: { message: "Backend" } }));
    await expect(listarEventos("at", "c", {})).rejects.toMatchObject({ status: 503 });
  });

  it("inserir: 409 (id já existe) é sinalizado; remover: 404/410 contam como sucesso; atualizar: 404 → null", async () => {
    fetchMock.mockResolvedValueOnce(resposta(409));
    expect(await inserirEvento("at", "c", { id: "x" })).toEqual({ existe: true });
    fetchMock.mockResolvedValueOnce(resposta(404));
    await expect(removerEvento("at", "c", "x")).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(resposta(410));
    await expect(removerEvento("at", "c", "x")).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(resposta(404));
    expect(await atualizarEvento("at", "c", "x", {})).toBeNull();
    fetchMock.mockResolvedValueOnce(resposta(200, { id: "x", etag: '"e"' }));
    expect(await atualizarEvento("at", "c", "x", {})).toEqual({ id: "x", etag: '"e"' });
  });

  it("falha de rede vira ErroGoogle (não vaza o erro cru)", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(listarEventos("at", "c", {})).rejects.toBeInstanceOf(ErroGoogle);
  });
});
