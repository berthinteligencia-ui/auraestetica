import Link from "next/link";
import { Check, X } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { formatarTelefone } from "@/lib/formatos/telefone";
import { criarClienteServidor } from "@/lib/supabase/server";
import { atualizarEspera } from "@/modules/agenda/actions";
import { FormEspera } from "./form-espera";

export const metadata = { title: "Lista de espera" };

const PERIODO = { manha: "Manhã", tarde: "Tarde", qualquer: "Qualquer" } as const;

type Linha = {
  id: string;
  cliente_id: string;
  servico_id: string;
  profissional_id: string | null;
  data_de: string | null;
  data_ate: string | null;
  periodo: keyof typeof PERIODO;
  observacao: string | null;
  created_at: string;
  clientes: { nome: string; telefone_e164: string } | null;
  servicos: { nome: string } | null;
  profissionais: { nome: string } | null;
};

const dataBr = (iso: string) => iso.split("-").reverse().join("/");

export default async function EsperaPage({ searchParams }: { searchParams: Promise<{ salvo?: string }> }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const { salvo } = await searchParams;
  const supabase = await criarClienteServidor();
  const [r, servR, profR] = await Promise.all([
    supabase.from("lista_espera").select("*, clientes(nome, telefone_e164), servicos(nome), profissionais(nome)").eq("status", "aguardando").order("created_at").limit(300),
    supabase.from("servicos").select("id, nome").eq("ativo", true).order("nome"),
    supabase.from("profissionais").select("id, nome").eq("ativo", true).order("nome"),
  ]);
  const lista = (r.data ?? []) as unknown as Linha[];
  const dia = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: perfil.fusoHorario });

  return (
    <>
      <CabecalhoPagina titulo="Lista de espera" descricao="Clientes aguardando um horário. Quando abrir uma vaga, agende direto daqui." />
      <AvisoSalvo mostrar={salvo === "1"} />
      <div className="space-y-8">
        <FormEspera servicos={servR.data ?? []} profissionais={profR.data ?? []} />
        <section>
          <h2 className="mb-2 text-base font-semibold">Aguardando ({lista.length})</h2>
          {lista.length === 0 ? (
            <EstadoVazio texto="Ninguém na lista de espera." />
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Serviço</TableHead>
                    <TableHead>Preferência</TableHead>
                    <TableHead>Desde</TableHead>
                    <TableHead className="text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lista.map((l) => {
                    const p = new URLSearchParams({ cliente: l.cliente_id, servico: l.servico_id });
                    if (l.profissional_id) p.set("profissional", l.profissional_id);
                    if (l.data_de) p.set("data", l.data_de);
                    return (
                      <TableRow key={l.id}>
                        <TableCell>
                          <Link href={`/clientes/${l.cliente_id}`} className="font-medium hover:underline">{l.clientes?.nome}</Link>
                          <span className="block text-xs text-muted-foreground">{l.clientes ? formatarTelefone(l.clientes.telefone_e164) : ""}</span>
                        </TableCell>
                        <TableCell>{l.servicos?.nome}</TableCell>
                        <TableCell className="space-x-1 text-sm">
                          <Badge variant="secondary">{PERIODO[l.periodo]}</Badge>
                          {l.profissionais?.nome && <span>{l.profissionais.nome}</span>}
                          {(l.data_de || l.data_ate) && <span className="text-muted-foreground">{l.data_de ? dataBr(l.data_de) : "…"} a {l.data_ate ? dataBr(l.data_ate) : "…"}</span>}
                          {l.observacao && <span className="block text-xs text-muted-foreground">{l.observacao}</span>}
                        </TableCell>
                        <TableCell>{dia.format(new Date(l.created_at))}</TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            <Link href={`/agenda/novo?${p}`} className={buttonVariants({ size: "sm" })}>Agendar</Link>
                            <form action={atualizarEspera.bind(null, l.id, "atendido")}><Button type="submit" variant="outline" size="icon-sm" aria-label="Marcar como atendido"><Check /></Button></form>
                            <form action={atualizarEspera.bind(null, l.id, "cancelado")}><Button type="submit" variant="ghost" size="icon-sm" aria-label="Remover da lista"><X /></Button></form>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
