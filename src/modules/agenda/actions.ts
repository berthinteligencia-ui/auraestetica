"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao, type Perfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import {
  agendamentoSchema,
  bloqueioSchema,
  configAgendaSchema,
  esperaSchema,
  lerHorarios,
  mudancaStatusSchema,
  remarcacaoSchema,
} from "./schema";
import { localParaDate } from "./tempo";

const ATENDIMENTO = ["admin", "atendente"] as const;
const uuid = z.uuid();
type Supabase = Awaited<ReturnType<typeof criarClienteServidor>>;

const texto = (fd: FormData, k: string) => String(fd.get(k) ?? "");

/** Cliente pelo id (vindo da ficha) ou pelo telefone digitado (identidade no WhatsApp). */
async function resolverCliente(supabase: Supabase, clienteId: string | null, telefone: string | null) {
  const q = supabase.from("clientes").select("id").is("anonimizado_em", null);
  const { data } = clienteId ? await q.eq("id", clienteId).maybeSingle() : await q.eq("telefone_e164", telefone ?? "").maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

// ---------------------------------------------------------------------
// Agendamentos
// ---------------------------------------------------------------------
export async function criarAgendamento(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(ATENDIMENTO);
  const valores = valoresDoForm(fd);
  const dados = agendamentoSchema.safeParse({
    cliente_id: texto(fd, "cliente_id"),
    telefone: texto(fd, "telefone"),
    servico_id: texto(fd, "servico_id"),
    profissional_id: texto(fd, "profissional_id"),
    sala_id: texto(fd, "sala_id"),
    data: texto(fd, "data"),
    hora: texto(fd, "hora"),
    encaixe: fd.get("encaixe") === "on",
    observacoes: texto(fd, "observacoes"),
  });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };
  const d = dados.data;

  const supabase = await criarClienteServidor();
  const clienteId = await resolverCliente(supabase, d.cliente_id, d.telefone);
  if (!clienteId) return { erros: { telefone: "Cliente não encontrado. Cadastre-o em Clientes primeiro." }, valores };

  const inicio = localParaDate(d.data, d.hora, perfil.fusoHorario).toISOString();
  const { data: id, error } = await supabase.rpc("criar_agendamento", {
    p_cliente: clienteId,
    p_servico: d.servico_id,
    p_profissional: d.profissional_id,
    p_inicio: inicio,
    p_sala: d.sala_id,
    p_encaixe: d.encaixe,
    p_observacoes: d.observacoes,
  });
  if (error) return { erro: mensagemErroBanco(error), valores };

  revalidatePath("/agenda");
  redirect(`/agenda/${id}?salvo=1`);
}

export async function remarcarAgendamento(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(ATENDIMENTO);
  if (!uuid.safeParse(id).success) return { erro: "Agendamento inválido." };
  const valores = valoresDoForm(fd);
  const dados = remarcacaoSchema.safeParse({
    data: texto(fd, "data"),
    hora: texto(fd, "hora"),
    profissional_id: texto(fd, "profissional_id"),
    sala_id: texto(fd, "sala_id"),
    encaixe: fd.get("encaixe") === "on",
  });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.rpc("remarcar_agendamento", {
    p_id: id,
    p_novo_inicio: localParaDate(dados.data.data, dados.data.hora, perfil.fusoHorario).toISOString(),
    p_profissional: dados.data.profissional_id,
    p_sala: dados.data.sala_id,
    p_encaixe: dados.data.encaixe,
  });
  if (error) return { erro: mensagemErroBanco(error), valores };

  revalidatePath("/agenda");
  redirect(`/agenda/${id}?salvo=1`);
}

/** Usada pelo arrastar-e-soltar da grade. Devolve o resultado (sem redirect) para a UI mostrar. */
export async function arrastarAgendamento(
  id: string,
  data: string,
  hora: string,
  profissionalId: string | null,
  salaId: string | null,
): Promise<{ ok: boolean; mensagem: string }> {
  let perfil: Perfil;
  try {
    perfil = await exigirPerfilAcao(ATENDIMENTO);
  } catch {
    return { ok: false, mensagem: "Você não tem permissão para remarcar." };
  }
  const parse = remarcacaoSchema.safeParse({ data, hora, profissional_id: profissionalId ?? "", sala_id: salaId ?? "", encaixe: false });
  if (!uuid.safeParse(id).success || !parse.success) return { ok: false, mensagem: "Horário inválido." };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.rpc("remarcar_agendamento", {
    p_id: id,
    p_novo_inicio: localParaDate(parse.data.data, parse.data.hora, perfil.fusoHorario).toISOString(),
    p_profissional: parse.data.profissional_id,
    p_sala: parse.data.sala_id,
    p_encaixe: false,
  });
  if (error) return { ok: false, mensagem: mensagemErroBanco(error) };
  revalidatePath("/agenda");
  return { ok: true, mensagem: "Agendamento remarcado." };
}

export async function mudarStatusAgendamento(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  await exigirPerfilAcao(["admin", "atendente", "profissional"]); // o banco restringe o profissional aos próprios
  if (!uuid.safeParse(id).success) return { erro: "Agendamento inválido." };
  const dados = mudancaStatusSchema.safeParse({ status: texto(fd, "status"), motivo: texto(fd, "motivo") });
  if (!dados.success) return { erro: "Ação inválida." };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.rpc("alterar_status_agendamento", {
    p_id: id,
    p_status: dados.data.status,
    p_motivo: dados.data.motivo,
  });
  if (error) return { erro: mensagemErroBanco(error) };

  revalidatePath("/agenda");
  revalidatePath(`/agenda/${id}`);
  return { ok: true, mensagem: "Status atualizado." };
}

// ---------------------------------------------------------------------
// Bloqueios
// ---------------------------------------------------------------------
export async function criarBloqueio(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(ATENDIMENTO);
  const valores = valoresDoForm(fd);
  const dados = bloqueioSchema.safeParse({
    tipo: texto(fd, "tipo"),
    profissional_id: texto(fd, "profissional_id"),
    sala_id: texto(fd, "sala_id"),
    data_inicio: texto(fd, "data_inicio"),
    hora_inicio: texto(fd, "hora_inicio"),
    data_fim: texto(fd, "data_fim") || texto(fd, "data_inicio"),
    hora_fim: texto(fd, "hora_fim"),
    dia_inteiro: fd.get("dia_inteiro") === "on",
    motivo: texto(fd, "motivo"),
  });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };
  const d = dados.data;

  const tz = perfil.fusoHorario;
  const inicio = localParaDate(d.data_inicio, d.dia_inteiro ? "00:00" : d.hora_inicio, tz);
  // dia inteiro: até 00:00 do dia seguinte ao último dia
  const fim = d.dia_inteiro ? localParaDate(nextDay(d.data_fim), "00:00", tz) : localParaDate(d.data_fim, d.hora_fim, tz);

  const supabase = await criarClienteServidor();
  const { error } = await supabase.from("bloqueios").insert({
    clinica_id: perfil.clinicaId,
    profissional_id: d.profissional_id,
    sala_id: d.sala_id,
    inicio: inicio.toISOString(),
    fim: fim.toISOString(),
    tipo: d.tipo,
    motivo: d.motivo,
    criado_por: perfil.id,
  });
  if (error) return { erro: mensagemErroBanco(error), valores };

  revalidatePath("/agenda", "layout");
  redirect("/agenda/bloqueios?salvo=1");
}

function nextDay(data: string): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export async function removerBloqueio(id: string): Promise<void> {
  await exigirPerfilAcao(ATENDIMENTO);
  if (!uuid.safeParse(id).success) return;
  const supabase = await criarClienteServidor();
  await supabase.from("bloqueios").delete().eq("id", id);
  revalidatePath("/agenda", "layout");
}

// ---------------------------------------------------------------------
// Lista de espera
// ---------------------------------------------------------------------
export async function adicionarEspera(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(ATENDIMENTO);
  const valores = valoresDoForm(fd);
  const dados = esperaSchema.safeParse({
    cliente_id: texto(fd, "cliente_id"),
    telefone: texto(fd, "telefone"),
    servico_id: texto(fd, "servico_id"),
    profissional_id: texto(fd, "profissional_id"),
    data_de: texto(fd, "data_de"),
    data_ate: texto(fd, "data_ate"),
    periodo: texto(fd, "periodo") || "qualquer",
    observacao: texto(fd, "observacao"),
  });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const clienteId = await resolverCliente(supabase, dados.data.cliente_id, dados.data.telefone);
  if (!clienteId) return { erros: { telefone: "Cliente não encontrado. Cadastre-o em Clientes primeiro." }, valores };

  const { error } = await supabase.from("lista_espera").insert({
    clinica_id: perfil.clinicaId,
    cliente_id: clienteId,
    servico_id: dados.data.servico_id,
    profissional_id: dados.data.profissional_id,
    data_de: dados.data.data_de,
    data_ate: dados.data.data_ate,
    periodo: dados.data.periodo,
    observacao: dados.data.observacao,
    criado_por: perfil.id,
  });
  if (error) return { erro: mensagemErroBanco(error), valores };

  revalidatePath("/agenda/espera");
  redirect("/agenda/espera?salvo=1");
}

export async function atualizarEspera(id: string, status: "atendido" | "cancelado"): Promise<void> {
  await exigirPerfilAcao(ATENDIMENTO);
  if (!uuid.safeParse(id).success || !["atendido", "cancelado"].includes(status)) return;
  const supabase = await criarClienteServidor();
  await supabase.from("lista_espera").update({ status }).eq("id", id);
  revalidatePath("/agenda/espera");
}

// ---------------------------------------------------------------------
// Expediente e regras (admin)
// ---------------------------------------------------------------------
export async function salvarHorarios(profissionalId: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid.safeParse(profissionalId).success) return { erro: "Profissional inválido." };
  const valores = valoresDoForm(fd);
  const { blocos, erros } = lerHorarios(fd);
  if (Object.keys(erros).length) return { erros, valores };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.rpc("salvar_horarios_profissional", { p_profissional: profissionalId, p_blocos: blocos });
  if (error) return { erro: mensagemErroBanco(error), valores };

  revalidatePath("/agenda", "layout");
  redirect(`/profissionais/${profissionalId}/horarios?salvo=1`);
}

export async function salvarConfigAgenda(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const dados = configAgendaSchema.safeParse(Object.fromEntries(["antecedencia_min_horas", "limite_remarcacoes", "slot_min", "janela_max_dias", "horas_expirar_sinal"].map((k) => [k, texto(fd, k)])));
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.from("config_agenda").update(dados.data).eq("clinica_id", perfil.clinicaId);
  if (error) return { erro: mensagemErroBanco(error), valores };

  revalidatePath("/agenda", "layout");
  redirect("/configuracoes/agenda?salvo=1");
}
