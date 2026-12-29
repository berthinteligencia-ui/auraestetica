import Link from "next/link";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { ROTULO_FORMATO, type Analise, type Formato, type Metricas } from "@/modules/marketing/tipos";
import { Atualizar } from "../partes";
import { BotaoAnalisar } from "./botao-analisar";

export const metadata = { title: "Resultados do Instagram" };

type Linha = { id: string; tema: string; formato: Formato; publicado_em: string; metricas: Metricas | null };
const COLUNAS = [["views", "Visualizações"], ["reach", "Alcance"], ["likes", "Curtidas"], ["comments", "Comentários"], ["saved", "Salvos"], ["shares", "Envios"]] as const;
const num = (n: number | undefined) => (n === undefined ? "—" : n.toLocaleString("pt-BR"));

export default async function ResultadosPage() {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const db = await criarClienteServidor();
  const [{ data: posts }, { data: analises }] = await Promise.all([
    db.from("marketing_posts").select("id, tema, formato, publicado_em, metricas").eq("status", "publicado").order("publicado_em", { ascending: false }).limit(50),
    db.from("marketing_pedidos").select("status, resultado, erro, created_at").eq("tipo", "analise").order("created_at", { ascending: false }).limit(10),
  ]);
  const lista = (posts ?? []) as Linha[];
  const ultima = analises?.[0];
  const pronta = analises?.find((a) => a.status === "feito");
  const r = pronta?.resultado as Analise | undefined;
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });
  const blocos = r ? ([["O que funcionou", r.funcionou], ["O que melhorar", r.melhorar], ["Próxima semana", r.proximos]] as const).filter(([, x]) => x.length) : [];

  return (
    <>
      <Atualizar ativo={ultima?.status === "pendente"} />
      <CabecalhoPagina titulo="Resultados do Instagram" descricao="Posts publicados pela equipe. Os números são atualizados a cada 6 horas durante 30 dias." acoes={PODE_ADMINISTRAR.includes(perfil.papel) && <BotaoAnalisar />} />
      {ultima?.status === "pendente" && <p role="status" className="mb-4 text-sm text-muted-foreground">O analista está trabalhando…</p>}
      {ultima?.status === "falhou" && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{ultima.erro}</p>}
      {r && pronta && (
        <Card className="mb-6">
          <CardHeader><CardTitle>Análise de {fmt.format(new Date(pronta.created_at))}</CardTitle></CardHeader>
          <CardContent className="space-y-4 text-sm">
            <p>{r.resumo}</p>
            <div className="grid gap-4 md:grid-cols-3">
              {blocos.map(([titulo, itens]) => <div key={titulo}><h3 className="mb-1 font-semibold">{titulo}</h3><ul className="list-disc space-y-1 pl-5 text-muted-foreground">{itens.map((x) => <li key={x}>{x}</li>)}</ul></div>)}
            </div>
            <p className="text-xs text-muted-foreground">O estrategista usa esta análise no próximo planejamento.</p>
          </CardContent>
        </Card>
      )}
      {lista.length === 0 ? (
        <EstadoVazio texto="Nenhum post publicado pela equipe ainda." />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead>Post</TableHead><TableHead>Publicado</TableHead>{COLUNAS.map(([k, t]) => <TableHead key={k} className="text-right">{t}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {lista.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="max-w-72 whitespace-normal"><Link href={`/campanhas/equipe/${p.id}`} className="font-medium hover:underline">{p.tema}</Link><span className="block text-xs text-muted-foreground">{ROTULO_FORMATO[p.formato]}</span></TableCell>
                  <TableCell>{fmt.format(new Date(p.publicado_em))}</TableCell>
                  {COLUNAS.map(([k]) => <TableCell key={k} className="text-right font-mono tabular-nums">{num(p.metricas?.[k])}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">“—” quer dizer que o Instagram ainda não informou. Os números podem atrasar até 48 horas.</p>
    </>
  );
}
