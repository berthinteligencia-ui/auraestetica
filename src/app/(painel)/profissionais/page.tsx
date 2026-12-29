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
import { excluirProfissional } from "@/modules/profissionais/actions";

export const metadata = { title: "Profissionais" };

type Linha = {
  id: string;
  nome: string;
  especialidade: string | null;
  registro_conselho: string | null;
  cor: string;
  comissao_percentual: number;
  ativo: boolean;
};

export default async function ProfissionaisPage({ searchParams }: { searchParams: Promise<{ salvo?: string; excluido?: string }> }) {
  const perfil = await exigirPerfil();
  const { salvo, excluido } = await searchParams;
  const supabase = await criarClienteServidor();
  const { data } = await supabase
    .from("profissionais")
    .select("id, nome, especialidade, registro_conselho, cor, comissao_percentual, ativo")
    .order("nome");
  const lista = (data ?? []) as Linha[];
  const admin = PODE_ADMINISTRAR.includes(perfil.papel);

  return (
    <>
      <CabecalhoPagina
        titulo="Profissionais"
        descricao="Equipe que atende na clínica."
        acoes={
          admin && (
            <Link href="/profissionais/novo" className={buttonVariants()}>
              <Plus /> Novo profissional
            </Link>
          )
        }
      />
      <AvisoSalvo mostrar={salvo === "1"} />
      <AvisoSalvo mostrar={excluido === "1"} texto="Profissional excluído com sucesso." />
      {lista.length === 0 ? (
        <EstadoVazio texto="Nenhum profissional cadastrado ainda." />
      ) : (
        <div className="overflow-x-auto rounded-2xl bg-card ring-1 ring-border/80">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nome</TableHead>
                <TableHead>Especialidade</TableHead>
                <TableHead>Registro</TableHead>
                <TableHead>Comissão</TableHead>
                <TableHead>Status</TableHead>
                {admin && <TableHead className="text-right">Ações</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {lista.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="font-medium">
                    <span className="mr-2 inline-block size-2.5 rounded-full align-middle" style={{ background: p.cor }} />
                    {admin ? <Link href={`/profissionais/${p.id}`} className="hover:underline">{p.nome}</Link> : p.nome}
                  </TableCell>
                  <TableCell>{p.especialidade ?? "—"}</TableCell>
                  <TableCell>{p.registro_conselho ?? "—"}</TableCell>
                  <TableCell>{Number(p.comissao_percentual)}%</TableCell>
                  <TableCell>
                    <Badge variant={p.ativo ? "default" : "secondary"}>{p.ativo ? "Ativo" : "Inativo"}</Badge>
                  </TableCell>
                  {admin && (
                    <TableCell className="text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <Link href={`/profissionais/${p.id}/horarios`} className="px-2 text-xs font-medium text-primary hover:underline">
                          Expediente
                        </Link>
                        <BotaoExcluir
                          acao={excluirProfissional.bind(null, p.id)}
                          titulo="Excluir profissional"
                          nomeItem={p.nome}
                          descricaoExtra="Se houver agendamentos ou lista de espera ligados a este profissional, a exclusão será bloqueada."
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
