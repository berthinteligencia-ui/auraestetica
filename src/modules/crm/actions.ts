"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { localParaDate } from "@/modules/agenda/tempo";
import { LIMITE_BYTES_CSV, prepararImportacao, type ErroImportacao } from "./csv";
import { campanhaSchema, montarSegmento, tagSchema } from "./schema";

const uuid = z.uuid();

// ---------------------------------------------------------------- Funil

export async function moverCliente(clienteId: string, etapaId: string): Promise<void> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(clienteId).success || !uuid.safeParse(etapaId).success) redirect("/funil?erro=" + encodeURIComponent("Dados inválidos."));
  const supabase = await criarClienteServidor();
  // a RLS garante a clínica; a FK composta impede etapa de outra clínica
  const { error } = await supabase.from("clientes").update({ etapa_funil_id: etapaId }).eq("id", clienteId).is("anonimizado_em", null);
  revalidatePath("/funil");
  if (error) redirect("/funil?erro=" + encodeURIComponent(mensagemErroBanco(error)));
  redirect("/funil");
}

// ---------------------------------------------------------------- Tags

export async function criarTag(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  const valores = valoresDoForm(fd);
  const dados = tagSchema.safeParse({ nome: String(fd.get("nome") ?? ""), cor: String(fd.get("cor") ?? ""), categoria: String(fd.get("categoria") ?? "") });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };
  const { error } = await (await criarClienteServidor()).from("tags").insert({ clinica_id: perfil.clinicaId, ...dados.data });
  if (error) return { erro: error.code === "23505" ? "Já existe uma tag com este nome." : mensagemErroBanco(error), valores };
  revalidatePath("/configuracoes/tags");
  redirect("/configuracoes/tags?salvo=1");
}

export async function removerTag(id: string): Promise<void> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(id).success) redirect("/configuracoes/tags");
  const { error } = await (await criarClienteServidor()).from("tags").delete().eq("id", id);
  revalidatePath("/configuracoes/tags");
  if (error) redirect("/configuracoes/tags?erro=" + encodeURIComponent(mensagemErroBanco(error)));
  redirect("/configuracoes/tags?salvo=1");
}

// ---------------------------------------------------------------- Campanhas

function lerFormCampanha(fd: FormData) {
  const s = (k: string) => String(fd.get(k) ?? "");
  return {
    nome: s("nome"),
    tipo: s("tipo"),
    mensagem: s("mensagem"),
    status: s("status"),
    tag_ids: fd.getAll("tag_ids").filter((x): x is string => typeof x === "string"),
    dias_sem_visita: s("dias_sem_visita"),
    aniversario: s("aniversario"),
    agendada_para: s("agendada_para"),
  };
}

export async function criarCampanha(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const dados = campanhaSchema.safeParse(lerFormCampanha(fd));
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  // o campo datetime-local vem sem fuso (AAAA-MM-DDTHH:MM): interpreta no fuso da clínica
  let agendada: string | null = null;
  if (dados.data.agendada_para) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(dados.data.agendada_para);
    if (!m) return { erros: { agendada_para: "Data inválida" }, valores };
    agendada = localParaDate(m[1], m[2], perfil.fusoHorario).toISOString();
  }
  const { data, error } = await (await criarClienteServidor())
    .from("campanhas")
    .insert({
      clinica_id: perfil.clinicaId,
      nome: dados.data.nome,
      tipo: dados.data.tipo,
      mensagem: dados.data.mensagem,
      segmento: montarSegmento(dados.data),
      agendada_para: agendada,
      criada_por: perfil.id,
    })
    .select("id")
    .single();
  if (error) return { erro: mensagemErroBanco(error), valores };
  revalidatePath("/campanhas");
  redirect(`/campanhas/${data.id}?salvo=1`);
}

async function rpcCampanha(nome: "iniciar_campanha" | "cancelar_campanha", id: string, ok: string) {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid.safeParse(id).success) redirect("/campanhas");
  const { error } = await (await criarClienteServidor()).rpc(nome, { p_id: id });
  revalidatePath("/campanhas");
  revalidatePath(`/campanhas/${id}`);
  if (error) redirect(`/campanhas/${id}?erro=${encodeURIComponent(mensagemErroBanco(error))}`);
  redirect(`/campanhas/${id}?${ok}=1`);
}

export const iniciarCampanha = async (id: string) => rpcCampanha("iniciar_campanha", id, "iniciada");
export const cancelarCampanha = async (id: string) => rpcCampanha("cancelar_campanha", id, "cancelada");

export async function excluirRascunho(id: string): Promise<void> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid.safeParse(id).success) redirect("/campanhas");
  // a RLS só permite apagar enquanto for rascunho
  await (await criarClienteServidor()).from("campanhas").delete().eq("id", id).eq("status", "rascunho");
  revalidatePath("/campanhas");
  redirect("/campanhas?salvo=1");
}

// ---------------------------------------------------------------- Importação de clientes (CSV)

export type EstadoImportacao = {
  erro?: string;
  concluido?: boolean;
  importados?: number;
  jaExistiam?: number;
  erros?: ErroImportacao[];
};

export async function importarClientes(_: EstadoImportacao, fd: FormData): Promise<EstadoImportacao> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  const arquivo = fd.get("arquivo");
  if (!(arquivo instanceof File) || arquivo.size === 0) return { erro: "Escolha um arquivo CSV." };
  if (arquivo.size > LIMITE_BYTES_CSV) return { erro: "Arquivo grande demais (máximo 900 KB)." };

  const preparo = prepararImportacao(await arquivo.text());
  if (preparo.fatal) return { erro: preparo.fatal };

  const supabase = await criarClienteServidor();
  const { data: etapa } = await supabase.from("etapas_funil").select("id").eq("slug", "novo").maybeSingle();

  // telefones já cadastrados (não sobrescreve nem duplica ninguém)
  const existentes = new Set<string>();
  const tels = preparo.validas.map((v) => v.telefone);
  for (let i = 0; i < tels.length; i += 200) {
    const { data } = await supabase.from("clientes").select("telefone_e164").in("telefone_e164", tels.slice(i, i + 200)).is("anonimizado_em", null);
    for (const r of data ?? []) existentes.add((r as { telefone_e164: string }).telefone_e164);
  }

  const erros = [...preparo.erros];
  const novos = preparo.validas.filter((v) => !existentes.has(v.telefone));
  let importados = 0;
  for (let i = 0; i < novos.length; i += 100) {
    const lote = novos.slice(i, i + 100);
    const { error } = await supabase.from("clientes").insert(
      lote.map((v) => ({
        clinica_id: perfil.clinicaId,
        nome: v.nome,
        telefone_e164: v.telefone,
        email: v.email,
        origem: v.origem ?? "Importação",
        data_nascimento: v.data_nascimento,
        status: "lead",
        etapa_funil_id: etapa?.id ?? null,
        responsavel_id: perfil.id,
      })),
    );
    if (error) {
      // lote recusado (ex.: corrida com outro cadastro): tenta linha a linha para apontar a culpada
      for (const v of lote) {
        const r = await supabase.from("clientes").insert({
          clinica_id: perfil.clinicaId, nome: v.nome, telefone_e164: v.telefone, email: v.email, origem: v.origem ?? "Importação",
          data_nascimento: v.data_nascimento, status: "lead", etapa_funil_id: etapa?.id ?? null, responsavel_id: perfil.id,
        });
        if (r.error) erros.push({ linha: v.linha, motivo: mensagemErroBanco(r.error) });
        else importados += 1;
      }
    } else importados += lote.length;
  }
  revalidatePath("/clientes");
  erros.sort((a, b) => a.linha - b.linha);
  return { concluido: true, importados, jaExistiam: existentes.size, erros: erros.slice(0, 100) };
}

// ---------------------------------------------------------------- Prévia do público

export type EstadoPrevia = { erro?: string; total?: number; elegiveis?: number; optOut?: number; semConsentimento?: number };

/** Só contagens (nunca nomes): quantos receberiam, e por que os demais ficam de fora. */
export async function previaPublico(_: EstadoPrevia, fd: FormData): Promise<EstadoPrevia> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  const dados = campanhaSchema.safeParse({ ...lerFormCampanha(fd), nome: String(fd.get("nome") ?? "") || "prévia", mensagem: String(fd.get("mensagem") ?? "") || "prévia" });
  if (!dados.success) return { erro: Object.values(errosDoZod(dados.error))[0] ?? "Confira os filtros." };
  const { data, error } = await (await criarClienteServidor()).rpc("previa_campanha", { p_segmento: montarSegmento(dados.data) }).single();
  if (error || !data) return { erro: mensagemErroBanco(error) };
  const r = data as { total: number; elegiveis: number; opt_out: number; sem_consentimento: number };
  return { total: Number(r.total), elegiveis: Number(r.elegiveis), optOut: Number(r.opt_out), semConsentimento: Number(r.sem_consentimento) };
}
