"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { excluirCadastroAdmin } from "@/lib/exclusao";
import { criarClienteServidor } from "@/lib/supabase/server";

const salaSchema = z.object({
  nome: z.string().trim().min(1, "Informe o nome da sala").max(80),
  descricao: z
    .string()
    .trim()
    .max(500)
    .transform((v) => (v === "" ? null : v)),
  ativa: z.boolean(),
});

async function salvar(id: string | null, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const dados = salaSchema.safeParse({
    nome: String(fd.get("nome") ?? ""),
    descricao: String(fd.get("descricao") ?? ""),
    ativa: fd.get("ativa") === "on",
  });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { error } = id
    ? await supabase.from("salas").update(dados.data).eq("id", id)
    : await supabase.from("salas").insert({ ...dados.data, clinica_id: perfil.clinicaId });
  if (error) {
    return { erro: error.code === "23505" ? "Já existe uma sala com este nome." : mensagemErroBanco(error), valores };
  }
  revalidatePath("/salas");
  redirect("/salas?salvo=1");
}

export async function criarSala(_: EstadoAcao, fd: FormData) {
  return salvar(null, fd);
}

export async function atualizarSala(id: string, _: EstadoAcao, fd: FormData) {
  if (!z.uuid().safeParse(id).success) return { erro: "Sala inválida." };
  return salvar(id, fd);
}

export async function excluirSala(id: string) {
  return excluirCadastroAdmin({
    tabela: "salas",
    id,
    rotaLista: "/salas",
    mensagemInvalido: "Sala inválida.",
    mensagemNaoEncontrado: "Sala não encontrada.",
    mensagemEmUso:
      "Esta sala já possui agendamentos ligados a ela e não pode ser excluída. Desative o cadastro para manter o histórico.",
  });
}
