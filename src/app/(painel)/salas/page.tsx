import Link from "next/link";
import { Plus } from "lucide-react";
import { BotaoExcluir } from "@/components/forms/botao-excluir";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { excluirSala } from "@/modules/salas/actions";

export const metadata = { title: "Salas" };

export default async function SalasPage({
  searchParams,
}: {
  searchParams: Promise<{ salvo?: string; excluido?: string }>;
}) {
  const perfil = await exigirPerfil();
  const { salvo, excluido } = await searchParams;
  const supabase = await criarClienteServidor();
  const { data } = await supabase.from("salas").select("id, nome, descricao, ativa").order("nome");
  const salas = (data ?? []) as { id: string; nome: string; descricao: string | null; ativa: boolean }[];
  const admin = PODE_ADMINISTRAR.includes(perfil.papel);

  return (
    <>
      <CabecalhoPagina
        titulo="Salas"
        descricao="Ambientes de atendimento usados na agenda."
        acoes={
          admin && (
            <Link href="/salas/novo" className={buttonVariants()}>
              <Plus /> Nova sala
            </Link>
          )
        }
      />
      <AvisoSalvo mostrar={salvo === "1"} />
      <AvisoSalvo mostrar={excluido === "1"} texto="Sala excluída com sucesso." />
      {salas.length === 0 ? (
        <EstadoVazio texto="Nenhuma sala cadastrada ainda." />
      ) : (
        <div className="overflow-x-auto rounded-2xl bg-card ring-1 ring-border/80">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sala</TableHead>
                <TableHead>Descrição</TableHead>
                <TableHead>Status</TableHead>
                {admin && <TableHead className="text-right">Ações</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {salas.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">
                    {admin ? <Link href={`/salas/${s.id}`} className="hover:underline">{s.nome}</Link> : s.nome}
                  </TableCell>
                  <TableCell>{s.descricao ?? "—"}</TableCell>
                  <TableCell>
                    <Badge variant={s.ativa ? "default" : "secondary"}>{s.ativa ? "Ativa" : "Inativa"}</Badge>
                  </TableCell>
                  {admin && (
                    <TableCell className="text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <Link href={`/salas/${s.id}`} className="px-2 text-xs font-medium text-primary hover:underline">
                          Editar
                        </Link>
                        <BotaoExcluir
                          acao={excluirSala.bind(null, s.id)}
                          titulo="Excluir sala"
                          nomeItem={s.nome}
                          descricaoExtra="Se houver agendamentos ligados a esta sala, a exclusão será bloqueada."
                        />
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
