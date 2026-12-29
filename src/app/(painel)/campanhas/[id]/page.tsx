import Link from "next/link";
import { notFound } from "next/navigation";
import { Ban, Play, Trash2 } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { cancelarCampanha, excluirRascunho, iniciarCampanha } from "@/modules/crm/actions";
import { ROTULO_STATUS_CAMPANHA, ROTULO_TIPO_CAMPANHA, textoDaCampanha } from "@/modules/crm/schema";
import { z } from "zod";

export const metadata = { title: "Campanha" };

const MOTIVO: Record<string, string> = {
  opt_out: "Pediu para não receber",
  sem_consentimento_marketing: "Sem consentimento de marketing",
  campanha_cancelada: "Campanha cancelada",
  cliente_anonimizado: "Cliente anonimizado",
  interrompido: "Interrompido durante o envio (não foi reenviado para evitar duplicidade)",
};
const STATUS_DEST: Record<string, string> = { pendente: "Na fila", enviando: "Enviando", enviado: "Enviado", falhou: "Falhou", ignorado: "Não enviado" };

type Dest = { id: string; status: string; erro: string | null; enviado_em: string | null; clientes: { nome: string } | null };

export default async function CampanhaPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ salvo?: string; erro?: string; iniciada?: string; cancelada?: string }> }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const { id } = await params;
  const sp = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();
  const supabase = await criarClienteServidor();
  const { data: c } = await supabase.from("campanhas").select("id, nome, tipo, mensagem, segmento, status, total, agendada_para, iniciada_em, concluida_em").eq("id", id).maybeSingle();
  if (!c) notFound();

  const { data } = await supabase.from("campanha_destinatarios").select("id, status, erro, enviado_em, clientes(nome)").eq("campanha_id", id).order("status").limit(300);
  const dest = (data ?? []) as unknown as Dest[];
  // contagens reais (a lista abaixo é limitada a 300 linhas)
  const estados = ["pendente", "enviando", "enviado", "falhou", "ignorado"] as const;
  const contagens = Object.fromEntries(
    await Promise.all(estados.map(async (st) => [st, (await supabase.from("campanha_destinatarios").select("id", { count: "exact", head: true }).eq("campanha_id", id).eq("status", st)).count ?? 0] as const)),
  ) as Record<(typeof estados)[number], number>;
  const contagem = (st: (typeof estados)[number]) => contagens[st];
  const admin = PODE_ADMINISTRAR.includes(perfil.papel);
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });
  const seg = (c.segmento ?? {}) as Record<string, unknown>;
  const filtros = [
    seg.status && `status: ${seg.status}`,
    Array.isArray(seg.tag_ids) && seg.tag_ids.length > 0 && `${seg.tag_ids.length} tag(s)`,
    seg.dias_sem_visita && `sem voltar há ${seg.dias_sem_visita}+ dias`,
    seg.aniversario && `aniversário: ${seg.aniversario === "hoje" ? "hoje" : "no mês"}`,
  ].filter(Boolean);

  return (
    <>
      <CabecalhoPagina
        titulo={c.nome}
        descricao={`${ROTULO_TIPO_CAMPANHA[c.tipo as keyof typeof ROTULO_TIPO_CAMPANHA] ?? c.tipo} · ${ROTULO_STATUS_CAMPANHA[c.status] ?? c.status}`}
        acoes={
          admin && (
            <>
              {c.status === "rascunho" && (
                <>
                  <form action={iniciarCampanha.bind(null, c.id)}><Button type="submit"><Play /> Iniciar envio</Button></form>
                  <form action={excluirRascunho.bind(null, c.id)}><Button type="submit" variant="outline"><Trash2 /> Excluir rascunho</Button></form>
                </>
              )}
              {(c.status === "enviando" || c.status === "rascunho") && (
                <form action={cancelarCampanha.bind(null, c.id)}><Button type="submit" variant="outline"><Ban /> Cancelar</Button></form>
              )}
            </>
          )
        }
      />
      <AvisoSalvo mostrar={sp.salvo === "1"} />
      <AvisoSalvo mostrar={sp.iniciada === "1"} texto="Campanha iniciada. Os envios acontecem aos poucos, nas próximas execuções das rotinas." />
      <AvisoSalvo mostrar={sp.cancelada === "1"} texto="Campanha cancelada. O que ainda não foi enviado não será." />
      {sp.erro && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{sp.erro}</p>}

      <div className="mb-6 grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Mensagem</CardTitle></CardHeader>
          <CardContent><p className="whitespace-pre-wrap text-sm">{textoDaCampanha(c.mensagem, "Mariana Souza")}</p></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Público e andamento</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>Filtros: {filtros.length ? filtros.join(" · ") : "todos os clientes (que autorizaram marketing)"}</p>
            {c.agendada_para && <p>Começa em {fmt.format(new Date(c.agendada_para))}</p>}
            {c.status !== "rascunho" && (
              <p className="flex flex-wrap gap-2">
                <Badge>{contagem("enviado")} enviados</Badge>
                <Badge variant="secondary">{contagem("pendente") + contagem("enviando")} na fila</Badge>
                {contagem("falhou") > 0 && <Badge variant="destructive">{contagem("falhou")} falhas</Badge>}
                {contagem("ignorado") > 0 && <Badge variant="outline">{contagem("ignorado")} não enviados</Badge>}
                <span className="text-muted-foreground">de {c.total}</span>
              </p>
            )}
            {c.status === "rascunho" && <p className="text-muted-foreground">Ao iniciar, o público é calculado e só entra quem tem consentimento de marketing e não pediu para sair.</p>}
          </CardContent>
        </Card>
      </div>

      {dest.length > 0 && (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead>Cliente</TableHead><TableHead>Situação</TableHead><TableHead>Detalhe</TableHead><TableHead>Enviado em</TableHead></TableRow></TableHeader>
            <TableBody>
              {dest.map((d) => (
                <TableRow key={d.id}>
                  <TableCell>{d.clientes?.nome ?? "—"}</TableCell>
                  <TableCell><Badge variant={d.status === "falhou" ? "destructive" : d.status === "enviado" ? "default" : "secondary"}>{STATUS_DEST[d.status] ?? d.status}</Badge></TableCell>
                  <TableCell className="text-sm text-muted-foreground">{d.erro ? (MOTIVO[d.erro] ?? d.erro) : ""}</TableCell>
                  <TableCell>{d.enviado_em ? fmt.format(new Date(d.enviado_em)) : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="mt-4"><Link href="/campanhas" className="text-sm text-muted-foreground hover:underline">← Todas as campanhas</Link></p>
    </>
  );
}
