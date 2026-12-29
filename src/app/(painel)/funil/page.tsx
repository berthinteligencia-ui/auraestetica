import Link from "next/link";
import { ChevronLeft, ChevronRight, UserX } from "lucide-react";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { formatarTelefone } from "@/lib/formatos/telefone";
import { criarClienteServidor } from "@/lib/supabase/server";
import { moverCliente } from "@/modules/crm/actions";

export const metadata = { title: "Funil de clientes" };

const POR_COLUNA = 40;

type Etapa = { id: string; slug: string; nome: string; ordem: number; cor: string | null };
type Card = { id: string; nome: string; telefone_e164: string; status: string; etapa_funil_id: string | null; marketing_opt_out: boolean };

export default async function FunilPage({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  await exigirPerfil(PODE_EDITAR_CLIENTES);
  const sp = await searchParams;
  const supabase = await criarClienteServidor();

  const [{ data: etapasBrutas }, { data: totais }] = await Promise.all([
    supabase.from("etapas_funil").select("id, slug, nome, ordem, cor").order("ordem"),
    supabase.rpc("relatorio_funil"),
  ]);
  const etapas = (etapasBrutas ?? []) as Etapa[];
  const total = new Map(((totais ?? []) as { etapa_id: string; total: number }[]).map((t) => [t.etapa_id, Number(t.total)]));

  // um select por coluna: cada uma mostra os mais recentes e o total real vem do relatório
  const colunas = await Promise.all(
    etapas.map(async (e) => {
      const { data } = await supabase
        .from("clientes")
        .select("id, nome, telefone_e164, status, etapa_funil_id, marketing_opt_out")
        .eq("etapa_funil_id", e.id)
        .is("anonimizado_em", null)
        .order("updated_at", { ascending: false })
        .limit(POR_COLUNA);
      return { etapa: e, cards: (data ?? []) as Card[] };
    }),
  );
  const perdido = etapas.find((e) => e.slug === "perdido");

  return (
    <>
      <CabecalhoPagina titulo="Funil de clientes" descricao="Acompanhe cada cliente do primeiro contato à recorrência. Agendar e concluir consultas move o cliente sozinho; você ajusta o resto." />
      {sp.erro && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{sp.erro}</p>}

      <div className="flex gap-3 overflow-x-auto pb-3">
        {colunas.map(({ etapa, cards }, i) => {
          const anterior = etapas[i - 1];
          const proxima = etapas[i + 1];
          const n = total.get(etapa.id) ?? cards.length;
          return (
            <section key={etapa.id} aria-label={etapa.nome} className="flex w-72 shrink-0 flex-col gap-2 rounded-2xl bg-surface-low p-3">
              <header className="flex items-center justify-between px-1">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <span className="size-2.5 rounded-full bg-muted-foreground/40" style={etapa.cor ? { backgroundColor: etapa.cor } : undefined} aria-hidden="true" />
                  {etapa.nome}
                </h2>
                <Badge variant="secondary">{n}</Badge>
              </header>
              {cards.length === 0 && <p className="px-1 py-6 text-center text-xs text-muted-foreground">Ninguém nesta etapa.</p>}
              {cards.map((c) => (
                <article key={c.id} className="space-y-2 rounded-xl border bg-card p-3 text-sm">
                  <div>
                    <Link href={`/clientes/${c.id}`} className="font-medium hover:underline">{c.nome}</Link>
                    <p className="text-xs text-muted-foreground">{formatarTelefone(c.telefone_e164)}</p>
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex gap-1">
                      {anterior && (
                        <form action={moverCliente.bind(null, c.id, anterior.id)}>
                          <Button type="submit" size="icon-sm" variant="outline" title={`Mover para ${anterior.nome}`} aria-label={`Mover ${c.nome} para ${anterior.nome}`}><ChevronLeft /></Button>
                        </form>
                      )}
                      {proxima && (
                        <form action={moverCliente.bind(null, c.id, proxima.id)}>
                          <Button type="submit" size="icon-sm" variant="outline" title={`Mover para ${proxima.nome}`} aria-label={`Mover ${c.nome} para ${proxima.nome}`}><ChevronRight /></Button>
                        </form>
                      )}
                    </div>
                    {perdido && etapa.id !== perdido.id && (
                      <form action={moverCliente.bind(null, c.id, perdido.id)}>
                        <Button type="submit" size="sm" variant="ghost" title="Marcar como perdido"><UserX /> Perdido</Button>
                      </form>
                    )}
                  </div>
                </article>
              ))}
              {n > cards.length && <p className="px-1 text-center text-xs text-muted-foreground">Mostrando os {cards.length} mais recentes de {n}.</p>}
            </section>
          );
        })}
      </div>
    </>
  );
}
