import { notFound } from "next/navigation";
import { z } from "zod";
import { ZonaExclusao } from "@/components/forms/botao-excluir";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { atualizarServico, excluirServico } from "@/modules/servicos/actions";
import { FormServico, type ServicoForm } from "../form-servico";

export const metadata = { title: "Editar serviço" };

export default async function EditarServicoPage({ params }: { params: Promise<{ id: string }> }) {
  await exigirPerfil(PODE_ADMINISTRAR);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();

  const supabase = await criarClienteServidor();
  const [servico, profissionais, vinculos] = await Promise.all([
    supabase.from("servicos").select("*").eq("id", id).maybeSingle(),
    supabase.from("profissionais").select("id, nome").eq("ativo", true).order("nome"),
    supabase.from("servico_profissionais").select("profissional_id").eq("servico_id", id),
  ]);
  if (!servico.data) notFound();

  return (
    <>
      <CabecalhoPagina titulo="Editar serviço" descricao={servico.data.nome} />
      <FormServico
        acao={atualizarServico.bind(null, id)}
        servico={servico.data as ServicoForm}
        profissionais={profissionais.data ?? []}
        selecionados={(vinculos.data ?? []).map((v: { profissional_id: string }) => v.profissional_id)}
      />
      <ZonaExclusao
        acao={excluirServico.bind(null, id)}
        titulo="Excluir serviço"
        nomeItem={servico.data.nome}
        descricao="Remove o serviço do catálogo da clínica. Se já houver consultas ligadas a ele, desative o cadastro acima."
        descricaoExtra="Se houver agendamentos ou lista de espera ligados a este serviço, a exclusão será bloqueada."
        className="mt-8 max-w-2xl"
      />
    </>
  );
}
