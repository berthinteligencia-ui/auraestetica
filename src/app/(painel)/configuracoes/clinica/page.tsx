import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { FormClinica, type ClinicaForm } from "./form-clinica";

export const metadata = { title: "Dados da clínica" };

export default async function ClinicaPage({ searchParams }: { searchParams: Promise<{ salvo?: string }> }) {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  const { salvo } = await searchParams;
  const supabase = await criarClienteServidor();
  const { data } = await supabase.from("clinicas").select("*").eq("id", perfil.clinicaId).single();
  return (
    <>
      <CabecalhoPagina titulo="Dados da clínica" />
      <AvisoSalvo mostrar={salvo === "1"} />
      <FormClinica clinica={data as ClinicaForm} />
    </>
  );
}
