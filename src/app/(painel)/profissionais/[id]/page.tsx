import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ZonaExclusao } from "@/components/forms/botao-excluir";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { buttonVariants } from "@/components/ui/button";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { atualizarProfissional, excluirProfissional } from "@/modules/profissionais/actions";
import { FormProfissional, type ProfissionalForm } from "../form-profissional";

export const metadata = { title: "Editar profissional" };

export default async function EditarProfissionalPage({ params }: { params: Promise<{ id: string }> }) {
  await exigirPerfil(PODE_ADMINISTRAR);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();

  const supabase = await criarClienteServidor();
  const [prof, usuarios] = await Promise.all([
    supabase.from("profissionais").select("*").eq("id", id).maybeSingle(),
    supabase.from("usuarios").select("id, nome, email").eq("ativo", true).order("nome"),
  ]);
  if (!prof.data) notFound();

  return (
    <>
      <CabecalhoPagina
        titulo="Editar profissional"
        descricao={prof.data.nome}
        acoes={<Link href={`/profissionais/${id}/horarios`} className={buttonVariants({ variant: "outline" })}>Expediente</Link>}
      />
      <FormProfissional
        acao={atualizarProfissional.bind(null, id)}
        profissional={prof.data as ProfissionalForm}
        usuarios={usuarios.data ?? []}
      />
      <ZonaExclusao
        acao={excluirProfissional.bind(null, id)}
        titulo="Excluir profissional"
        nomeItem={prof.data.nome}
        descricao="Remove o profissional e seus horários do sistema. Se já houver consultas ligadas a ele, desative o cadastro acima."
        descricaoExtra="Se houver agendamentos ou lista de espera ligados a este profissional, a exclusão será bloqueada."
        className="mt-8 max-w-2xl"
      />
    </>
  );
}
