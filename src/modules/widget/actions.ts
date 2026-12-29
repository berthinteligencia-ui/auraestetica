"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { enviarTexto, ErroWhatsapp } from "@/modules/whatsapp/conexao";
import { apagarAcesso, criarAcesso, lerWidget } from "./dados";
import { INSTRUCOES } from "./script";

export type RetornoWidget = { ok: boolean; erro?: string };

const falha = (e: unknown): RetornoWidget => {
  if (e instanceof ErroWhatsapp) return { ok: false, erro: e.message };
  console.error("[widget]", e instanceof Error ? e.message.slice(0, 200) : "erro");
  return { ok: false, erro: "Não foi possível concluir. Tente novamente." };
};

export async function ativarWidget(): Promise<RetornoWidget> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  try {
    await criarAcesso(perfil.clinicaId);
  } catch (e) {
    return falha(e);
  }
  revalidatePath("/configuracoes/widget");
  return { ok: true };
}

export async function desativarWidget(): Promise<RetornoWidget> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  try {
    await apagarAcesso(perfil.clinicaId);
  } catch (e) {
    return falha(e);
  }
  revalidatePath("/configuracoes/widget");
  return { ok: true };
}

/** Só para números já cadastrados para avisos: eles já recebem estes dados pelo WhatsApp. */
export async function enviarWidget(numeroId: string): Promise<RetornoWidget> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!z.uuid().safeParse(numeroId).success) return { ok: false, erro: "Número inválido." };
  try {
    const { data } = await criarClienteAdmin().from("alerta_numeros").select("telefone_e164").eq("id", numeroId).eq("clinica_id", perfil.clinicaId).maybeSingle();
    if (!data) return { ok: false, erro: "Número não encontrado." };
    const w = await lerWidget(perfil.clinicaId);
    if (!w) return { ok: false, erro: "Crie o widget primeiro." };
    await enviarTexto(perfil.clinicaId, data.telefone_e164 as string, INSTRUCOES);
    await enviarTexto(perfil.clinicaId, data.telefone_e164 as string, w.script);
    return { ok: true };
  } catch (e) {
    return falha(e);
  }
}
