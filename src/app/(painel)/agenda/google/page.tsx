import Link from "next/link";
import { Check } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { liberarEAgendar, resolverPendenciaGoogle } from "@/modules/google/actions";

export const metadata = { title: "Pendências do Google Agenda" };

const TIPO: Record<string, { rotulo: string; ajuda: string }> = {
  sem_cliente: { rotulo: "Cliente não identificado", ajuda: "Parece um agendamento, mas nenhum cliente cadastrado bate com o telefone/e-mail. O horário está bloqueado; use “Liberar e agendar” e escolha o cliente." },
  cliente_identificado: { rotulo: "Cliente identificado", ajuda: "O horário está bloqueado por causa do evento. Use “Liberar e agendar”; depois apague o evento original no Google (senão ele aparece duplicado e qualquer edição nele bloqueia o horário de novo)." },
  conflito_horario: { rotulo: "Remarcação recusada", ajuda: "Alguém mudou o horário no Google, mas o sistema não pôde aceitar. Ajuste num dos dois lados." },
  excluido_no_google: { rotulo: "Evento apagado no Google", ajuda: "A consulta continua ativa no sistema. Cancele-a aqui se foi de propósito." },
};

type Linha = { id: string; tipo: string; resumo: string | null; inicio: string | null; fim: string | null; criada_em: string; cliente_id: string | null; agendamento_id: string | null; profissionais: { nome: string } | null; clientes: { nome: string } | null };

export default async function PendenciasGooglePage({ searchParams }: { searchParams: Promise<{ salvo?: string; erro?: string }> }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const sp = await searchParams;
  const { data } = await (await criarClienteServidor())
    .from("google_pendencias")
    .select("id, tipo, resumo, inicio, fim, criada_em, cliente_id, agendamento_id, profissionais(nome), clientes(nome)")
    .is("resolvida_em", null)
    .order("inicio", { ascending: true, nullsFirst: false })
    .limit(200);
  const lista = (data ?? []) as unknown as Linha[];
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });

  return (
    <>
      <CabecalhoPagina titulo="Google Agenda" descricao="Eventos e mudanças vindos do Google que precisam de uma decisão da recepção." />
      <AvisoSalvo mostrar={sp.salvo === "1"} />
      {sp.erro && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{sp.erro}</p>}
      {lista.length === 0 ? (
        <EstadoVazio texto="Nenhuma pendência. Tudo o que veio do Google foi tratado automaticamente." />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead>Situação</TableHead><TableHead>Evento</TableHead><TableHead>Quando</TableHead><TableHead>Profissional</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {lista.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="max-w-xs"><Badge variant="secondary">{TIPO[p.tipo]?.rotulo ?? p.tipo}</Badge><p className="mt-1 text-xs text-muted-foreground">{TIPO[p.tipo]?.ajuda}</p></TableCell>
                  <TableCell className="max-w-xs">{p.resumo || "(sem título)"}{p.cliente_id && <Link href={`/clientes/${p.cliente_id}`} className="block text-xs underline">{p.clientes?.nome ?? "Ver cliente"}</Link>}{p.agendamento_id && <Link href={`/agenda/${p.agendamento_id}`} className="block text-xs underline">Abrir agendamento</Link>}</TableCell>
                  <TableCell>{p.inicio ? fmt.format(new Date(p.inicio)) : "—"}</TableCell>
                  <TableCell>{p.profissionais?.nome ?? "—"}</TableCell>
                  <TableCell className="text-right">
                    {(p.tipo === "cliente_identificado" || p.tipo === "sem_cliente") && (
                      <form action={liberarEAgendar.bind(null, p.id)} className="mb-1"><Button type="submit" size="sm">Liberar e agendar</Button></form>
                    )}
                    <form action={resolverPendenciaGoogle.bind(null, p.id)}><Button type="submit" size="sm" variant="outline"><Check /> Resolvido</Button></form>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
