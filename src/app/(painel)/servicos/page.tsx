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
import { formatarBRL } from "@/lib/formatos/dinheiro";
import { criarClienteServidor } from "@/lib/supabase/server";
import { excluirServico } from "@/modules/servicos/actions";

export const metadata = { title: "Serviços" };

type Linha = {
  id: string;
  nome: string;
  duracao_min: number;
  preco_centavos: number;
  exige_sinal: boolean;
  ativo: boolean;
  servico_profissionais: { profissional_id: string }[];
};

export default async function ServicosPage({
  searchParams,
}: {
  searchParams: Promise<{ salvo?: string; excluido?: string }>;
}) {
  const perfil = await exigirPerfil();
  const { salvo, excluido } = await searchParams;
  const supabase = await criarClienteServidor();
  const { data } = await supabase
    .from("servicos")
    .select("id, nome, duracao_min, preco_centavos, exige_sinal, ativo, servico_profissionais(profissional_id)")
    .order("nome");
  const servicos = (data ?? []) as Linha[];
  const admin = PODE_ADMINISTRAR.includes(perfil.papel);

  return (
    <>
      <CabecalhoPagina
        titulo="Serviços"
        descricao="Procedimentos oferecidos, duração, preço e profissionais habilitados."
        acoes={
          admin && (
            <Link href="/servicos/novo" className={buttonVariants()}>
              <Plus /> Novo serviço
            </Link>
          )
        }
      />
      <AvisoSalvo mostrar={salvo === "1"} />
      <AvisoSalvo mostrar={excluido === "1"} texto="Serviço excluído com sucesso." />
      {servicos.length === 0 ? (
        <EstadoVazio texto="Nenhum serviço cadastrado ainda." />
      ) : (
        <div className="overflow-x-auto rounded-2xl bg-card ring-1 ring-border/80">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Serviço</TableHead>
                <TableHead>Duração</TableHead>
                <TableHead>Preço</TableHead>
                <TableHead>Sinal</TableHead>
                <TableHead>Profissionais</TableHead>
                <TableHead>Status</TableHead>
                {admin && <TableHead className="text-right">Ações</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {servicos.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">
                    {admin ? <Link href={`/servicos/${s.id}`} className="hover:underline">{s.nome}</Link> : s.nome}
                  </TableCell>
                  <TableCell>{s.duracao_min} min</TableCell>
                  <TableCell className="tabular-nums">{formatarBRL(s.preco_centavos)}</TableCell>
                  <TableCell>{s.exige_sinal ? "Sim" : "—"}</TableCell>
                  <TableCell>{s.servico_profissionais.length}</TableCell>
                  <TableCell>
                    <Badge variant={s.ativo ? "default" : "secondary"}>{s.ativo ? "Ativo" : "Inativo"}</Badge>
                  </TableCell>
                  {admin && (
                    <TableCell className="text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <Link href={`/servicos/${s.id}`} className="px-2 text-xs font-medium text-primary hover:underline">
                          Editar
                        </Link>
                        <BotaoExcluir
                          acao={excluirServico.bind(null, s.id)}
                          titulo="Excluir serviço"
                          nomeItem={s.nome}
                          descricaoExtra="Se houver agendamentos ou lista de espera ligados a este serviço, a exclusão será bloqueada."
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
