import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { criarProfissional } from "@/modules/profissionais/actions";
import { FormProfissional } from "../form-profissional";

export const metadata = { title: "Novo profissional" };

export default async function NovoProfissionalPage() {
  await exigirPerfil(PODE_ADMINISTRAR);
  const supabase = await criarClienteServidor();
  const { data } = await supabase.from("usuarios").select("id, nome, email").eq("ativo", true).order("nome");
  return (
    <>
      <CabecalhoPagina titulo="Novo profissional" />
      <FormProfissional acao={criarProfissional} usuarios={data ?? []} />
    </>
  );
}
