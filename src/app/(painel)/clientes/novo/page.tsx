import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { criarCliente } from "@/modules/clientes/actions";
import { FormCliente } from "../form-cliente";

export const metadata = { title: "Novo cliente" };

export default async function NovoClientePage() {
  await exigirPerfil(PODE_EDITAR_CLIENTES);
  const supabase = await criarClienteServidor();
  const { data: tags } = await supabase.from("tags").select("id, nome").order("nome");
  return (
    <>
      <CabecalhoPagina titulo="Novo cliente" />
      <FormCliente acao={criarCliente} tags={tags ?? []} tagsSelecionadas={[]} novo />
    </>
  );
}
