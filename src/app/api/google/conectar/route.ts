import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { obterPerfil } from "@/lib/auth/sessao";
import { montarUrlDeAutorizacao } from "@/modules/google/api";
import { lerCredenciais } from "@/modules/google/dados";
import { urlDoApp } from "@/lib/url";

export const dynamic = "force-dynamic";

const COOKIE_STATE = "g_oauth_state";

const aqui = (caminho: string) => new URL(caminho, `${urlDoApp()}/`);

/** Início do OAuth: só administrador logado. O `state` aleatório fica num cookie httpOnly e é conferido no retorno (anti-CSRF). */
export async function GET() {
  const perfil = await obterPerfil();
  if (!perfil || !PODE_ADMINISTRAR.includes(perfil.papel)) return NextResponse.redirect(aqui("/sem-acesso"));
  const app = await lerCredenciais(perfil.clinicaId).catch(() => null);
  if (!app) return NextResponse.redirect(aqui("/configuracoes/google"));

  const state = randomBytes(32).toString("base64url");
  const resposta = NextResponse.redirect(montarUrlDeAutorizacao(app.clientId, state));
  resposta.cookies.set(COOKIE_STATE, state, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/google", maxAge: 600 });
  return resposta;
}
