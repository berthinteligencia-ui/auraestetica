"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { soTelas } from "@/lib/modo";
import { criarClienteServidor } from "@/lib/supabase/server";
import { executarJobs } from "@/modules/jobs/executar";
import { configLembretesSchema, modeloSchema, regraSchema } from "./schema";

const volta = (q: string) => redirect(`/lembretes?${q}`);

/** Roda as rotinas agora (útil em testes e quando o cron ainda não foi agendado). */
export async function processarAgora(): Promise<void> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (soTelas()) volta(`erro=${encodeURIComponent("As rotinas rodam sozinhas, a cada minuto, no computador que fica ligado.")}`);
  const r = await executarJobs();
  const q = new URLSearchParams({ reservados: String(r.lembretes.reservados), enviados: String(r.lembretes.enviados), falhas: String(r.lembretes.falhas) });
  if (r.erros.length) q.set("erro", "Algumas rotinas falharam; veja os logs do servidor.");
  revalidatePath("/lembretes");
  volta(q.toString());
}

export async function reenviarLembrete(id: string): Promise<void> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  const { error } = await (await criarClienteServidor()).rpc("reenviar_lembrete", { p_id: id });
  revalidatePath("/lembretes");
  if (error) volta(`erro=${encodeURIComponent(mensagemErroBanco(error))}`);
  volta("reenfileirado=1");
}

export async function resolverPendencia(id: string): Promise<void> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  const { error } = await (await criarClienteServidor()).rpc("resolver_pendencia_lembrete", { p_id: id });
  revalidatePath("/lembretes");
  if (error) volta(`erro=${encodeURIComponent(mensagemErroBanco(error))}`);
  volta("resolvido=1");
}

async function recalcular(supabase: Awaited<ReturnType<typeof criarClienteServidor>>) {
  await supabase.rpc("recalcular_lembretes");
}

export async function salvarConfigLembretes(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const dias = String(fd.get("pesquisa_dias") ?? "").trim();
  const dados = configLembretesSchema.safeParse({
    ativo: fd.get("ativo") === "on",
    silencioso_inicio: String(fd.get("silencioso_inicio") ?? ""),
    silencioso_fim: String(fd.get("silencioso_fim") ?? ""),
    pesquisa_dias: dias === "" ? null : Number(dias),
  });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.from("config_lembretes").update(dados.data).eq("clinica_id", perfil.clinicaId);
  if (error) return { erro: mensagemErroBanco(error), valores };
  await recalcular(supabase);
  revalidatePath("/configuracoes/lembretes");
  redirect("/configuracoes/lembretes?salvo=1");
}

export async function adicionarRegra(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const dados = regraSchema.safeParse({ servico_id: String(fd.get("servico_id") ?? ""), valor: String(fd.get("valor") ?? ""), unidade: String(fd.get("unidade") ?? "") });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.from("regras_lembrete").insert({ clinica_id: perfil.clinicaId, ...dados.data });
  if (error) return { erro: error.code === "23505" ? "Já existe um lembrete com essa antecedência." : mensagemErroBanco(error), valores };
  await recalcular(supabase);
  revalidatePath("/configuracoes/lembretes");
  redirect("/configuracoes/lembretes?salvo=1");
}

export async function removerRegra(id: string): Promise<void> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const supabase = await criarClienteServidor();
  await supabase.from("regras_lembrete").delete().eq("id", id).eq("clinica_id", perfil.clinicaId);
  await recalcular(supabase);
  revalidatePath("/configuracoes/lembretes");
  redirect("/configuracoes/lembretes?salvo=1");
}

export async function salvarModelo(tipo: "lembrete" | "pesquisa", _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (tipo !== "lembrete" && tipo !== "pesquisa") return { erro: "Modelo inválido." };
  const valores = valoresDoForm(fd);
  const dados = modeloSchema.safeParse({ corpo: String(fd.get("corpo") ?? "") });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const { error } = await (await criarClienteServidor()).from("templates_mensagem").update({ corpo: dados.data.corpo }).eq("clinica_id", perfil.clinicaId).eq("tipo", tipo);
  if (error) return { erro: mensagemErroBanco(error), valores };
  revalidatePath("/configuracoes/lembretes");
  return { ok: true, mensagem: "Modelo salvo.", valores };
}
