import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { criarServico } from "@/modules/servicos/actions";
import { FormServico } from "../form-servico";

export const metadata = { title: "Novo serviço" };

export default async function NovoServicoPage() {
  await exigirPerfil(PODE_ADMINISTRAR);
  const supabase = await criarClienteServidor();
  const { data } = await supabase.from("profissionais").select("id, nome").eq("ativo", true).order("nome");
  return (
    <>
      <CabecalhoPagina titulo="Novo serviço" />
      <FormServico acao={criarServico} profissionais={data ?? []} selecionados={[]} />
    </>
  );
}
