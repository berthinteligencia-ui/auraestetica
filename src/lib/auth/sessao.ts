import { cache } from "react";
import { redirect } from "next/navigation";
import { criarClienteServidor } from "@/lib/supabase/server";
import { ehPapel, type Papel } from "./papeis";

export type Perfil = {
  id: string;
  clinicaId: string;
  nome: string;
  email: string;
  papel: Papel;
  papelNome: string;
  clinicaNome: string;
  fusoHorario: string;
};

type EstadoSessao = { logado: boolean; perfil: Perfil | null };

/**
 * Sessão + perfil do usuário (id, clínica, papel). Usa getUser(), que valida o token
 * no Supabase Auth. Memoizado por requisição.
 * logado=true e perfil=null => tem login mas não tem (ou perdeu) vínculo ativo com uma clínica.
 */
export const obterSessao = cache(async (): Promise<EstadoSessao> => {
  const supabase = await criarClienteServidor();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { logado: false, perfil: null };

  const { data } = await supabase.from("meu_perfil").select("*").maybeSingle();
  if (!data || !ehPapel(data.papel)) return { logado: true, perfil: null };
  return {
    logado: true,
    perfil: {
      id: data.id,
      clinicaId: data.clinica_id,
      nome: data.nome,
      email: data.email,
      papel: data.papel,
      papelNome: data.papel_nome,
      clinicaNome: data.clinica_nome,
      fusoHorario: data.fuso_horario,
    },
  };
});

export async function obterPerfil(): Promise<Perfil | null> {
  return (await obterSessao()).perfil;
}

/**
 * Para páginas: sem login -> /login; login sem vínculo ativo (ex.: usuário desativado)
 * -> /sem-acesso (evita laço com o proxy); papel não permitido -> /sem-acesso.
 */
export async function exigirPerfil(papeis?: readonly Papel[]): Promise<Perfil> {
  const { logado, perfil } = await obterSessao();
  if (!logado) redirect("/login");
  if (!perfil || (papeis && !papeis.includes(perfil.papel))) redirect("/sem-acesso");
  return perfil;
}

export class ErroPermissao extends Error {
  constructor(mensagem = "Você não tem permissão para esta ação.") {
    super(mensagem);
  }
}

/** Para Server Actions (endpoints públicos!): sempre revalida login e papel. */
export async function exigirPerfilAcao(papeis: readonly Papel[]): Promise<Perfil> {
  const perfil = await obterPerfil();
  if (!perfil || !papeis.includes(perfil.papel)) throw new ErroPermissao();
  return perfil;
}
