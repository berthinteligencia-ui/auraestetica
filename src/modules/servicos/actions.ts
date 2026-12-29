"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { excluirCadastroAdmin } from "@/lib/exclusao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { lerFormServico, servicoSchema, sinalDe } from "./schema";

async function salvar(id: string | null, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const dados = servicoSchema.safeParse(lerFormServico(fd));
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };
  const d = dados.data;

  const sinal = d.exige_sinal ? sinalDe(d) : { sinal_percentual: null, sinal_centavos: null };
  const linha = {
    nome: d.nome,
    descricao: d.descricao,
    duracao_min: d.duracao_min,
    intervalo_apos_min: d.intervalo_apos_min,
    preco_centavos: d.preco,
    exige_sinal: d.exige_sinal,
    sinal_tipo: d.exige_sinal ? d.sinal_tipo : null,
    sinal_percentual: sinal.sinal_percentual,
    sinal_centavos: sinal.sinal_centavos,
    orientacoes_preparo: d.orientacoes_preparo,
    ativo: d.ativo,
  };

  const supabase = await criarClienteServidor();
  let servicoId = id;
  if (id) {
    const { error } = await supabase.from("servicos").update(linha).eq("id", id);
    if (error) return { erro: mensagemErroBanco(error), valores };
  } else {
    const { data, error } = await supabase
      .from("servicos")
      .insert({ ...linha, clinica_id: perfil.clinicaId })
      .select("id")
      .single();
    if (error) return { erro: mensagemErroBanco(error), valores };
    servicoId = data.id;
  }

  // Sincroniza profissionais habilitados
  const { data: atuais } = await supabase.from("servico_profissionais").select("profissional_id").eq("servico_id", servicoId!);
  const atuaisIds = new Set((atuais ?? []).map((r: { profissional_id: string }) => r.profissional_id));
  const novos = new Set(d.profissionais);
  const remover = [...atuaisIds].filter((p) => !novos.has(p));
  const adicionar = [...novos].filter((p) => !atuaisIds.has(p));
  if (remover.length) {
    const { error } = await supabase.from("servico_profissionais").delete().eq("servico_id", servicoId!).in("profissional_id", remover);
    if (error) return { erro: mensagemErroBanco(error), valores };
  }
  if (adicionar.length) {
    const { error } = await supabase
      .from("servico_profissionais")
      .insert(adicionar.map((p) => ({ clinica_id: perfil.clinicaId, servico_id: servicoId, profissional_id: p })));
    if (error) return { erro: mensagemErroBanco(error), valores };
  }

  revalidatePath("/servicos");
  redirect("/servicos?salvo=1");
}

export async function criarServico(_: EstadoAcao, fd: FormData) {
  return salvar(null, fd);
}

export async function atualizarServico(id: string, _: EstadoAcao, fd: FormData) {
  if (!z.uuid().safeParse(id).success) return { erro: "Serviço inválido." };
  return salvar(id, fd);
}

export async function excluirServico(id: string) {
  return excluirCadastroAdmin({
    tabela: "servicos",
    id,
    rotaLista: "/servicos",
    mensagemInvalido: "Serviço inválido.",
    mensagemNaoEncontrado: "Serviço não encontrado.",
    mensagemEmUso:
      "Este serviço já possui agendamentos ou lista de espera ligados a ele e não pode ser excluído. Desative o cadastro para manter o histórico.",
  });
}
