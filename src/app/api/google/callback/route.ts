import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { obterPerfil } from "@/lib/auth/sessao";
import { emailDaConta, trocarCodigo } from "@/modules/google/api";
import { lerCredenciais, salvarConfigGoogle } from "@/modules/google/dados";

export const dynamic = "force-dynamic";

const COOKIE_STATE = "g_oauth_state";
const aqui = (caminho: string, request: Request) => new URL(caminho, (process.env.NEXT_PUBLIC_APP_URL ?? new URL(request.url).origin).replace(/\/+$/, "") + "/");
const iguais = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Retorno do Google. A clínica vem do PERFIL logado (nunca da URL); o `state` precisa bater com o
 * cookie; o refresh token é guardado cifrado e nunca volta ao navegador.
 */
export async function GET(request: Request) {
  const falha = (m: string) => {
    const r = NextResponse.redirect(aqui(`/configuracoes/google?erro=${encodeURIComponent(m)}`, request));
    r.cookies.delete({ name: COOKIE_STATE, path: "/api/google" });
    return r;
  };
  const perfil = await obterPerfil();
  if (!perfil || !PODE_ADMINISTRAR.includes(perfil.papel)) return NextResponse.redirect(aqui("/sem-acesso", request));
  const app = await lerCredenciais(perfil.clinicaId).catch(() => null);
  if (!app) return falha("Salve primeiro o ID e a chave secreta do Google.");

  const url = new URL(request.url);
  if (url.searchParams.get("error")) return falha("O acesso não foi autorizado no Google.");
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  const cookie = request.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE_STATE}=`))?.slice(COOKIE_STATE.length + 1) ?? "";
  if (!state || !cookie || !iguais(state, cookie)) return falha("Sessão de autorização inválida ou expirada. Tente conectar de novo.");
  if (!code) return falha("O Google não enviou o código de autorização.");

  try {
    const t = await trocarCodigo(app, code);
    if (!t.refreshToken) return falha("O Google não devolveu a permissão de acesso contínuo. Remova o acesso do app em myaccount.google.com/permissions e conecte de novo.");
    await salvarConfigGoogle(perfil.clinicaId, t.refreshToken, await emailDaConta(t.accessToken), perfil.id);
  } catch (e) {
    return falha(e instanceof Error ? e.message : "Não foi possível concluir a conexão.");
  }
  const ok = NextResponse.redirect(aqui("/configuracoes/google?conectado=1", request));
  ok.cookies.delete({ name: COOKIE_STATE, path: "/api/google" });
  return ok;
}
