"use server";

import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { conectar, desconectar, situacao } from "./conexao";
import type { SituacaoWhatsapp } from "./utils";

const falha = (erro: string): SituacaoWhatsapp => ({ status: "desconectado", qrcode: null, paircode: null, numero: null, nomePerfil: null, erro });

/** Sem telefone -> QR code; com telefone -> código de pareamento. Depois consulte a situação. */
export async function conectarWhatsapp(telefone?: string): Promise<SituacaoWhatsapp> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const fone = String(telefone ?? "").replace(/\D/g, "");
  if (fone && !/^\d{10,15}$/.test(fone)) return falha("Telefone inválido. Use 55 + DDD + número (ex.: 5511999999999).");
  return conectar(perfil.clinicaId, fone || undefined);
}

export async function consultarWhatsapp(): Promise<SituacaoWhatsapp> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  return situacao(perfil.clinicaId);
}

export async function desconectarWhatsapp(): Promise<SituacaoWhatsapp> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  try {
    await desconectar(perfil.clinicaId);
    return situacao(perfil.clinicaId);
  } catch {
    return falha("Não foi possível concluir. Remova também o aparelho pelo celular, em Aparelhos conectados.");
  }
}
