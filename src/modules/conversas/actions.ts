"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { mensagemErroBanco } from "@/lib/acoes";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { MAX_ENVIO_BYTES } from "./arquivo";
import { citavel } from "./citavel";
import { enviarTextoDaEquipe } from "./envio";
import { prepararProvisorio } from "./midia";
import { marcarLidasNoWhatsapp } from "@/modules/whatsapp/conexao";

const uuid = z.uuid();
const ACOES = ["ler", "encerrar"] as const;
export type AcaoConversa = (typeof ACOES)[number];
export type ResultadoConversa = { ok: boolean; erro?: string };

/** Resposta da equipe: pausa o assistente nesta conversa e envia pelo WhatsApp. */
export async function responderConversa(id: string, texto: string, respostaA?: string): Promise<ResultadoConversa> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  const dados = z.object({ id: uuid, texto: z.string().trim().min(1, "Escreva a mensagem.").max(4000, "No máximo 4.000 caracteres.") }).safeParse({ id, texto });
  if (!dados.success) return { ok: false, erro: dados.error.issues[0].message };
  const { ok, erro } = await enviarTextoDaEquipe(perfil, dados.data.id, dados.data.texto, { resposta: await citavel(dados.data.id, respostaA) });
  revalidatePath("/conversas");
  return { ok, erro };
}

/** Arquivo grande: endereço para o navegador enviar direto ao armazenamento. A rota de envio confere e apaga. */
export async function prepararArquivo(id: string, tamanho: number): Promise<{ url: string; caminho: string } | { erro: string }> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(id).success || !(tamanho > 0 && tamanho <= MAX_ENVIO_BYTES)) return { erro: "O arquivo passa de 16 MB, o limite para envio." };
  const { data } = await (await criarClienteServidor()).from("conversas").select("id").eq("id", id).maybeSingle();
  if (!data) return { erro: "Conversa não encontrada." };
  try {
    return await prepararProvisorio(perfil.clinicaId, id);
  } catch (e) {
    console.error("[conversas] preparar arquivo:", e instanceof Error ? e.message.slice(0, 200) : "erro");
    return { erro: "Não foi possível preparar o envio. Tente novamente." };
  }
}

/** As mensagens ainda não lidas, para avisar o WhatsApp quando a equipe abre a conversa. */
async function avisarLeitura(clinicaId: string, id: string): Promise<void> {
  const supabase = await criarClienteServidor();
  const { data: c } = await supabase.from("conversas").select("jid, nao_lidas").eq("id", id).maybeSingle();
  if (!c?.jid || !c.nao_lidas) return;
  const { data } = await supabase.from("mensagens").select("provedor_id").eq("conversa_id", id).eq("autor", "cliente").not("provedor_id", "is", null).order("created_at", { ascending: false }).limit(Math.min(c.nao_lidas, 50));
  await marcarLidasNoWhatsapp(clinicaId, c.jid, (data ?? []).map((m) => m.provedor_id as string));
}

export async function acaoConversa(id: string, acao: AcaoConversa): Promise<ResultadoConversa> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(id).success || !ACOES.includes(acao)) return { ok: false, erro: "Dados inválidos." };
  if (acao === "ler") await avisarLeitura(perfil.clinicaId, id);
  const { error } = await (await criarClienteServidor()).rpc("conversa_acao", { p_id: id, p_acao: acao });
  if (error) return { ok: false, erro: mensagemErroBanco(error) };
  revalidatePath("/conversas");
  return { ok: true };
}

/** Abre (ou cria) a conversa a partir da ficha do cliente. */
export async function abrirConversa(clienteId: string): Promise<void> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(clienteId).success) redirect("/conversas");
  const { data, error } = await (await criarClienteServidor()).rpc("conversa_abrir", { p_cliente: clienteId });
  redirect(error ? `/clientes/${clienteId}` : `/conversas?c=${data}`);
}

export async function mudarEtapa(clienteId: string, etapaId: string): Promise<ResultadoConversa> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(clienteId).success || !uuid.safeParse(etapaId).success) return { ok: false, erro: "Dados inválidos." };
  const { error } = await (await criarClienteServidor()).from("clientes").update({ etapa_funil_id: etapaId }).eq("id", clienteId).is("anonimizado_em", null);
  if (error) return { ok: false, erro: mensagemErroBanco(error) };
  revalidatePath("/conversas");
  return { ok: true };
}

export async function alternarTag(clienteId: string, tagId: string, marcar: boolean): Promise<ResultadoConversa> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(clienteId).success || !uuid.safeParse(tagId).success) return { ok: false, erro: "Dados inválidos." };
  const tabela = (await criarClienteServidor()).from("cliente_tags");
  const { error } = marcar
    ? await tabela.upsert({ clinica_id: perfil.clinicaId, cliente_id: clienteId, tag_id: tagId }, { ignoreDuplicates: true })
    : await tabela.delete().eq("cliente_id", clienteId).eq("tag_id", tagId);
  if (error) return { ok: false, erro: mensagemErroBanco(error) };
  revalidatePath("/conversas");
  return { ok: true };
}
