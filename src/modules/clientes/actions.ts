"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { cifrar } from "@/lib/crypto/aesgcm";
import { hashCpf } from "@/lib/crypto/hmac";
import { criarClienteServidor } from "@/lib/supabase/server";
import { clienteSchema, consentimentoSchema, lerFormCliente, notaSchema, type ClienteEntrada } from "./schema";

const uuid = z.uuid();
const versaoTermo = () => process.env.CONSENTIMENTO_VERSAO_TERMO ?? "v1";

function colunasCliente(d: ClienteEntrada) {
  return {
    nome: d.nome,
    telefone_e164: d.telefone,
    email: d.email,
    cpf_cifrado: d.cpf ? cifrar(d.cpf) : null,
    cpf_hash: d.cpf ? hashCpf(d.cpf) : null,
    data_nascimento: d.data_nascimento,
    origem: d.origem,
    status: d.status,
  };
}

type Cliente = Awaited<ReturnType<typeof criarClienteServidor>>;

async function sincronizarTags(supabase: Cliente, clinicaId: string, clienteId: string, tags: string[]) {
  const { data } = await supabase.from("cliente_tags").select("tag_id").eq("cliente_id", clienteId);
  const atuais = new Set((data ?? []).map((r: { tag_id: string }) => r.tag_id));
  const novos = new Set(tags);
  const remover = [...atuais].filter((t) => !novos.has(t));
  const adicionar = [...novos].filter((t) => !atuais.has(t));
  if (remover.length) await supabase.from("cliente_tags").delete().eq("cliente_id", clienteId).in("tag_id", remover);
  if (adicionar.length)
    await supabase
      .from("cliente_tags")
      .insert(adicionar.map((t) => ({ clinica_id: clinicaId, cliente_id: clienteId, tag_id: t })));
}

export async function criarCliente(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  const valores = valoresDoForm(fd);
  const dados = clienteSchema.safeParse(lerFormCliente(fd));
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { data: etapa } = await supabase.from("etapas_funil").select("id").eq("slug", "novo").maybeSingle();

  const { data, error } = await supabase
    .from("clientes")
    .insert({
      ...colunasCliente(dados.data),
      clinica_id: perfil.clinicaId,
      etapa_funil_id: etapa?.id ?? null,
      responsavel_id: perfil.id,
    })
    .select("id")
    .single();
  if (error) return { erro: mensagemErroBanco(error), valores };

  await sincronizarTags(supabase, perfil.clinicaId, data.id, dados.data.tags);

  // Consentimento LGPD registrado com data/hora e quem coletou
  if (fd.get("consentimento_tratamento") === "on") {
    await supabase.from("consentimentos").insert({
      clinica_id: perfil.clinicaId,
      cliente_id: data.id,
      tipo: "tratamento_dados",
      concedido: true,
      versao_termo: versaoTermo(),
      canal: "painel",
      registrado_por: perfil.id,
    });
  }

  revalidatePath("/clientes");
  redirect(`/clientes/${data.id}?salvo=1`);
}

export async function atualizarCliente(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(id).success) return { erro: "Cliente inválido." };
  const valores = valoresDoForm(fd);
  const dados = clienteSchema.safeParse(lerFormCliente(fd));
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { data, error } = await supabase
    .from("clientes")
    .update(colunasCliente(dados.data))
    .eq("id", id)
    .is("anonimizado_em", null)
    .select("id");
  if (error) return { erro: mensagemErroBanco(error), valores };
  if (!data?.length) return { erro: "Cliente não encontrado.", valores };

  await sincronizarTags(supabase, perfil.clinicaId, id, dados.data.tags);
  revalidatePath("/clientes");
  redirect(`/clientes/${id}?salvo=1`);
}

/** Registra concessão/revogação de consentimento (append-only). Marketing atualiza o opt-out. */
export async function registrarConsentimento(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(id).success) return { erro: "Cliente inválido." };
  const dados = consentimentoSchema.safeParse({ tipo: fd.get("tipo"), concedido: fd.get("concedido"), canal: fd.get("canal") });
  if (!dados.success) return { erro: "Dados do consentimento inválidos." };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.from("consentimentos").insert({
    clinica_id: perfil.clinicaId,
    cliente_id: id,
    tipo: dados.data.tipo,
    concedido: dados.data.concedido,
    versao_termo: versaoTermo(),
    canal: dados.data.canal,
    registrado_por: perfil.id,
  });
  if (error) return { erro: mensagemErroBanco(error) };

  if (dados.data.tipo === "marketing") {
    await supabase
      .from("clientes")
      .update({
        marketing_opt_out: !dados.data.concedido,
        marketing_opt_out_em: dados.data.concedido ? null : new Date().toISOString(),
      })
      .eq("id", id);
  }
  revalidatePath(`/clientes/${id}`);
  return { ok: true, mensagem: "Consentimento registrado." };
}

export async function adicionarNota(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(["admin", "atendente", "profissional"]);
  if (!uuid.safeParse(id).success) return { erro: "Cliente inválido." };
  const dados = notaSchema.safeParse({ texto: fd.get("texto") });
  if (!dados.success) return { erros: errosDoZod(dados.error) };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.from("cliente_notas").insert({
    clinica_id: perfil.clinicaId,
    cliente_id: id,
    autor_tipo: "usuario",
    autor_id: perfil.id,
    texto_cifrado: cifrar(dados.data.texto),
  });
  if (error) return { erro: mensagemErroBanco(error) };
  revalidatePath(`/clientes/${id}`);
  return { ok: true, mensagem: "Nota adicionada." };
}

/** Direito de exclusão (LGPD): anonimiza o cliente. Exige digitar ANONIMIZAR. */
export async function anonimizarCliente(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid.safeParse(id).success) return { erro: "Cliente inválido." };
  if (String(fd.get("confirmacao") ?? "").trim() !== "ANONIMIZAR") return { erro: 'Digite "ANONIMIZAR" para confirmar.' };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.rpc("anonimizar_cliente", { p_cliente_id: id });
  if (error) return { erro: mensagemErroBanco(error) };
  revalidatePath("/clientes");
  redirect("/clientes?salvo=1");
}
