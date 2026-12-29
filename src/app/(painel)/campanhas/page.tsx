import Link from "next/link";
import { Plus, TriangleAlert } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { ROTULO_STATUS_CAMPANHA, ROTULO_TIPO_CAMPANHA } from "@/modules/crm/schema";

export const metadata = { title: "Campanhas" };

type Linha = { id: string; nome: string; tipo: keyof typeof ROTULO_TIPO_CAMPANHA; status: string; total: number; agendada_para: string | null; created_at: string };

export default async function CampanhasPage({ searchParams }: { searchParams: Promise<{ salvo?: string }> }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const sp = await searchParams;
  const { data } = await (await criarClienteServidor())
    .from("campanhas")
    .select("id, nome, tipo, status, total, agendada_para, created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  const lista = (data ?? []) as Linha[];
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });

  return (
    <>
      <CabecalhoPagina
        titulo="Campanhas de WhatsApp"
        descricao="Mensagens de marketing por WhatsApp para clientes que autorizaram."
        acoes={PODE_ADMINISTRAR.includes(perfil.papel) && <Link href="/campanhas/nova" className={buttonVariants()}><Plus /> Nova campanha</Link>}
      />
      <AvisoSalvo mostrar={sp.salvo === "1"} />
      <p className="mb-4 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>A conexão com o WhatsApp é <strong>não oficial</strong>: envios em massa podem levar ao bloqueio do número. Por isso há limite diário, intervalo entre mensagens e horário silencioso. Só recebem clientes com consentimento de marketing registrado, e quem responder SAIR deixa de receber.</span>
      </p>
      {lista.length === 0 ? (
        <EstadoVazio texto="Nenhuma campanha ainda." />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow><TableHead>Campanha</TableHead><TableHead>Tipo</TableHead><TableHead>Status</TableHead><TableHead>Destinatários</TableHead><TableHead>Criada em</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {lista.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium"><Link href={`/campanhas/${c.id}`} className="hover:underline">{c.nome}</Link></TableCell>
                  <TableCell>{ROTULO_TIPO_CAMPANHA[c.tipo] ?? c.tipo}</TableCell>
                  <TableCell><Badge variant={c.status === "enviando" ? "default" : "secondary"}>{ROTULO_STATUS_CAMPANHA[c.status] ?? c.status}</Badge></TableCell>
                  <TableCell>{c.status === "rascunho" ? "—" : c.total}</TableCell>
                  <TableCell>{fmt.format(new Date(c.created_at))}{c.agendada_para && <span className="block text-xs text-muted-foreground">começa em {fmt.format(new Date(c.agendada_para))}</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
