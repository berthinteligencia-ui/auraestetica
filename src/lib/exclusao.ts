import "server-only";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { mensagemErroBanco, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";

type OpcoesExclusao = {
  tabela: "profissionais" | "servicos" | "salas";
  id: string;
  rotaLista: string;
  mensagemInvalido: string;
  mensagemNaoEncontrado: string;
  mensagemEmUso: string;
};

/**
 * Exclui um cadastro mestre da clínica usando a sessão do admin (protegida por RLS).
 * Se houver agendamentos/histórico vinculados (erro 23503), bloqueia e orienta desativar.
 */
export async function excluirCadastroAdmin({
  tabela,
  id,
  rotaLista,
  mensagemInvalido,
  mensagemNaoEncontrado,
  mensagemEmUso,
}: OpcoesExclusao): Promise<EstadoAcao> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!z.uuid().safeParse(id).success) return { erro: mensagemInvalido };

  const supabase = await criarClienteServidor();
  const { data, error } = await supabase.from(tabela).delete().eq("id", id).select("id");

  if (error) {
    if (error.code === "23503") return { erro: mensagemEmUso };
    return { erro: mensagemErroBanco(error) };
  }
  if (!data?.length) return { erro: mensagemNaoEncontrado };

  revalidatePath(rotaLista);
  redirect(`${rotaLista}?excluido=1`);
}
