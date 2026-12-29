import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { FormConfigAgenda, type ConfigAgenda } from "./form-config-agenda";

export const metadata = { title: "Regras da agenda" };

const PADRAO: ConfigAgenda = { antecedencia_min_horas: 2, limite_remarcacoes: 2, slot_min: 15, janela_max_dias: 90, horas_expirar_sinal: 2 };

export default async function ConfigAgendaPage({ searchParams }: { searchParams: Promise<{ salvo?: string }> }) {
  await exigirPerfil(PODE_ADMINISTRAR);
  const { salvo } = await searchParams;
  const supabase = await criarClienteServidor();
  const { data } = await supabase.from("config_agenda").select("antecedencia_min_horas, limite_remarcacoes, slot_min, janela_max_dias, horas_expirar_sinal").maybeSingle();
  return (
    <>
      <CabecalhoPagina titulo="Regras da agenda" descricao="Valem para o painel e, nas próximas fases, para o agente de IA." />
      <AvisoSalvo mostrar={salvo === "1"} />
      <FormConfigAgenda config={(data as ConfigAgenda | null) ?? PADRAO} />
    </>
  );
}
