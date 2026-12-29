"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { excluirCadastroAdmin } from "@/lib/exclusao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { profissionalSchema } from "./schema";

async function salvar(id: string | null, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const s = (k: string) => String(fd.get(k) ?? "");
  const dados = profissionalSchema.safeParse({
    nome: s("nome"),
    especialidade: s("especialidade"),
    registro_conselho: s("registro_conselho"),
    cor: s("cor") || "#3b82f6",
    comissao_percentual: s("comissao_percentual"),
    usuario_id: s("usuario_id"),
    ativo: fd.get("ativo") === "on",
  });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { error } = id
    ? await supabase.from("profissionais").update(dados.data).eq("id", id)
    : await supabase.from("profissionais").insert({ ...dados.data, clinica_id: perfil.clinicaId });
  if (error) {
    return {
      erro: error.code === "23505" ? "Este usuário já está vinculado a outro profissional." : mensagemErroBanco(error),
      valores,
    };
  }
  revalidatePath("/profissionais");
  redirect("/profissionais?salvo=1");
}

export async function criarProfissional(_: EstadoAcao, fd: FormData) {
  return salvar(null, fd);
}

export async function atualizarProfissional(id: string, _: EstadoAcao, fd: FormData) {
  if (!z.uuid().safeParse(id).success) return { erro: "Profissional inválido." };
  return salvar(id, fd);
}

export async function excluirProfissional(id: string) {
  return excluirCadastroAdmin({
    tabela: "profissionais",
    id,
    rotaLista: "/profissionais",
    mensagemInvalido: "Profissional inválido.",
    mensagemNaoEncontrado: "Profissional não encontrado.",
    mensagemEmUso:
      "Este profissional já possui agendamentos ou lista de espera ligados a ele e não pode ser excluído. Desative o cadastro para manter o histórico.",
  });
}
