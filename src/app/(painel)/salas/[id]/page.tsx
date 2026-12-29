import { notFound } from "next/navigation";
import { z } from "zod";
import { ZonaExclusao } from "@/components/forms/botao-excluir";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { atualizarSala, excluirSala } from "@/modules/salas/actions";
import { FormSala } from "../form-sala";

export const metadata = { title: "Editar sala" };

export default async function EditarSalaPage({ params }: { params: Promise<{ id: string }> }) {
  await exigirPerfil(PODE_ADMINISTRAR);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const supabase = await criarClienteServidor();
  const { data } = await supabase.from("salas").select("nome, descricao, ativa").eq("id", id).maybeSingle();
  if (!data) notFound();
  return (
    <>
      <CabecalhoPagina titulo="Editar sala" descricao={data.nome} />
      <FormSala acao={atualizarSala.bind(null, id)} sala={data} />
      <ZonaExclusao
        acao={excluirSala.bind(null, id)}
        titulo="Excluir sala"
        nomeItem={data.nome}
        descricao="Remove a sala do sistema. Se já houver consultas ligadas a ela, desative o cadastro acima."
        descricaoExtra="Se houver agendamentos ligados a esta sala, a exclusão será bloqueada."
        className="mt-8 max-w-xl"
      />
    </>
  );
}
