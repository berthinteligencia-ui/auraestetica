"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { normalizarTelefone } from "@/lib/formatos/telefone";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { variantesTelefoneBR } from "@/modules/lembretes/utils";
import { enviarTexto, ErroWhatsapp, situacao } from "@/modules/whatsapp/conexao";
import { EVENTOS } from "./utils";

export type Retorno = { ok: boolean; erro?: string };

const eventos = z.array(z.enum(EVENTOS)).min(1, "Marque pelo menos um tipo de aviso.").max(EVENTOS.length);
const novo = z.object({ nome: z.string().trim().min(1, "Informe o nome.").max(60), telefone: z.string().max(30), eventos });

const feito = (error: { message: string; code?: string } | null): Retorno => {
  if (error) {
    if (error.code === "23505") return { ok: false, erro: "Este número já está na lista." };
    console.error("[alertas]", error.message.slice(0, 200));
    return { ok: false, erro: /schema cache|does not exist/i.test(error.message) ? "O banco de dados está desatualizado: rode no Supabase a migration 0023." : "Não foi possível salvar. Tente novamente." };
  }
  revalidatePath("/configuracoes/whatsapp");
  return { ok: true };
};

export async function adicionarNumero(dados: unknown): Promise<Retorno> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const lido = novo.safeParse(dados);
  if (!lido.success) return { ok: false, erro: lido.error.issues[0].message };
  const telefone = normalizarTelefone(lido.data.telefone);
  if (!telefone) return { ok: false, erro: "Telefone inválido. Use DDD + número." };
  const proprio = (await situacao(perfil.clinicaId)).numero;
  if (proprio && variantesTelefoneBR(telefone).some((v) => variantesTelefoneBR(`+${proprio}`).includes(v))) return { ok: false, erro: "Este é o próprio número da clínica: ele não recebe aviso de si mesmo." };
  const { error } = await criarClienteAdmin().from("alerta_numeros").insert({ clinica_id: perfil.clinicaId, nome: lido.data.nome, telefone_e164: telefone, eventos: lido.data.eventos });
  return feito(error);
}

export async function mudarEventos(id: string, marcados: unknown): Promise<Retorno> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const lido = eventos.safeParse(marcados);
  if (!z.uuid().safeParse(id).success || !lido.success) return { ok: false, erro: "Marque pelo menos um tipo de aviso." };
  const { error } = await criarClienteAdmin().from("alerta_numeros").update({ eventos: lido.data }).eq("id", id).eq("clinica_id", perfil.clinicaId);
  return feito(error);
}

export async function removerNumero(id: string): Promise<Retorno> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!z.uuid().safeParse(id).success) return { ok: false, erro: "Número inválido." };
  const { error } = await criarClienteAdmin().from("alerta_numeros").delete().eq("id", id).eq("clinica_id", perfil.clinicaId);
  return feito(error);
}

export async function testarNumero(id: string): Promise<Retorno> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!z.uuid().safeParse(id).success) return { ok: false, erro: "Número inválido." };
  const { data, error } = await criarClienteAdmin().from("alerta_numeros").select("telefone_e164").eq("id", id).eq("clinica_id", perfil.clinicaId).maybeSingle();
  if (error || !data) return { ok: false, erro: "Número não encontrado." };
  try {
    await enviarTexto(perfil.clinicaId, data.telefone_e164 as string, `🔔 *Teste de aviso*\nEste número vai receber os avisos de ${perfil.clinicaNome}.`);
    return { ok: true };
  } catch (e) {
    return { ok: false, erro: e instanceof ErroWhatsapp ? e.message : "Não foi possível enviar." };
  }
}
