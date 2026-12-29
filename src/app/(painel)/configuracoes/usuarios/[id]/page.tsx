import { notFound } from "next/navigation";
import { z } from "zod";
import { ZonaExclusao } from "@/components/forms/botao-excluir";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { atualizarUsuario, excluirUsuario } from "@/modules/usuarios/actions";
import { FormUsuario } from "../form-usuario";

export const metadata = { title: "Editar usuário" };

export default async function EditarUsuarioPage({ params }: { params: Promise<{ id: string }> }) {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const supabase = await criarClienteServidor();
  const { data } = await supabase.from("usuarios").select("nome, email, papel, ativo").eq("id", id).maybeSingle();
  if (!data) notFound();
  return (
    <>
      <CabecalhoPagina titulo="Editar usuário" descricao={data.email} />
      <FormUsuario acao={atualizarUsuario.bind(null, id)} usuario={data} />
      {id !== perfil.id && (
        <ZonaExclusao
          acao={excluirUsuario.bind(null, id)}
          titulo="Excluir usuário"
          nomeItem={data.nome}
          descricao="Remove o usuário e o acesso de login. Se já houver profissional, agendamentos ou histórico ligado a ele, desative o acesso acima."
          descricaoExtra="Só é possível excluir usuários sem registros ligados a eles."
          className="mt-8 max-w-xl"
        />
      )}
    </>
  );
}
