import { Trash2 } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { removerTag } from "@/modules/crm/actions";
import { FormTag } from "./form-tag";

export const metadata = { title: "Tags de clientes" };

export default async function TagsPage({ searchParams }: { searchParams: Promise<{ salvo?: string; erro?: string }> }) {
  await exigirPerfil(PODE_EDITAR_CLIENTES);
  const sp = await searchParams;
  const supabase = await criarClienteServidor();
  const { data } = await supabase.from("tags").select("id, nome, cor, categoria, cliente_tags(count)").order("nome");
  const tags = (data ?? []) as unknown as { id: string; nome: string; cor: string | null; categoria: string | null; cliente_tags: { count: number }[] }[];

  return (
    <>
      <CabecalhoPagina titulo="Tags de clientes" descricao="Etiquetas para segmentar clientes e campanhas. Aplique as tags na ficha do cliente." />
      <AvisoSalvo mostrar={sp.salvo === "1"} />
      {sp.erro && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{sp.erro}</p>}
      <Card className="mb-6">
        <CardHeader><CardTitle>Nova tag</CardTitle></CardHeader>
        <CardContent><FormTag /></CardContent>
      </Card>
      {tags.length === 0 ? (
        <EstadoVazio texto="Nenhuma tag criada ainda." />
      ) : (
        <ul className="divide-y rounded-2xl border bg-card">
          {tags.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-3">
                <span className="size-3 rounded-full border" style={t.cor ? { backgroundColor: t.cor } : undefined} aria-hidden="true" />
                <span className="font-medium">{t.nome}</span>
                {t.categoria && <Badge variant="outline">{t.categoria}</Badge>}
                <span className="text-xs text-muted-foreground">{t.cliente_tags?.[0]?.count ?? 0} cliente(s)</span>
              </div>
              <form action={removerTag.bind(null, t.id)}>
                <Button type="submit" variant="ghost" size="icon-sm" aria-label={`Excluir a tag ${t.nome}`} title="Excluir (remove a tag dos clientes)"><Trash2 /></Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
