import { notFound } from "next/navigation";
import { z } from "zod";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { FormHorarios } from "./form-horarios";

export const metadata = { title: "Expediente do profissional" };

export default async function HorariosPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ salvo?: string }> }) {
  await exigirPerfil(PODE_ADMINISTRAR);
  const { id } = await params;
  const { salvo } = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();

  const supabase = await criarClienteServidor();
  const [prof, horarios] = await Promise.all([
    supabase.from("profissionais").select("id, nome").eq("id", id).maybeSingle(),
    supabase.from("horarios_trabalho").select("dia_semana, hora_inicio, hora_fim").eq("profissional_id", id).order("dia_semana").order("hora_inicio"),
  ]);
  if (!prof.data) notFound();

  // Preenche d{dia}_{1|2}_ini/fim a partir das linhas (time vem como "08:00:00").
  const iniciais: Record<string, string> = {};
  const contagem: Record<number, number> = {};
  for (const h of (horarios.data ?? []) as { dia_semana: number; hora_inicio: string; hora_fim: string }[]) {
    const n = (contagem[h.dia_semana] = (contagem[h.dia_semana] ?? 0) + 1);
    if (n > 2) continue;
    iniciais[`d${h.dia_semana}_${n}_ini`] = h.hora_inicio.slice(0, 5);
    iniciais[`d${h.dia_semana}_${n}_fim`] = h.hora_fim.slice(0, 5);
  }

  return (
    <>
      <CabecalhoPagina titulo="Expediente" descricao={prof.data.nome} />
      <AvisoSalvo mostrar={salvo === "1"} />
      <FormHorarios profissionalId={id} iniciais={iniciais} />
    </>
  );
}
