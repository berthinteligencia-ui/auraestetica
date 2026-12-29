import { Download } from "lucide-react";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { formatarPct, periodoDoRelatorio, somar, taxas, type LinhaConfirmacao } from "@/modules/crm/relatorios";

export const metadata = { title: "Relatórios" };

export default async function RelatoriosPage({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string }> }) {
  const perfil = await exigirPerfil(["admin", "atendente", "profissional"]);
  const sp = await searchParams;
  const { de, ate } = periodoDoRelatorio(sp.de, sp.ate, perfil.fusoHorario);
  const supabase = await criarClienteServidor();

  // SECURITY INVOKER: a RLS de quem consulta vale (profissional só enxerga a própria agenda)
  const [conf, funil, origem] = await Promise.all([
    supabase.rpc("relatorio_confirmacao", { p_de: de, p_ate: ate }),
    supabase.rpc("relatorio_funil"),
    supabase.rpc("relatorio_origem", { p_de: de, p_ate: ate }),
  ]);
  const linhas = ((conf.data ?? []) as Record<string, unknown>[]).map((r) => ({
    servico: String(r.servico), profissional: String(r.profissional),
    total: Number(r.total), confirmados: Number(r.confirmados), concluidos: Number(r.concluidos), faltas: Number(r.faltas), cancelados: Number(r.cancelados),
  })) satisfies LinhaConfirmacao[];
  const t = somar(linhas);
  const tt = taxas(t);
  const etapas = ((funil.data ?? []) as { etapa_id: string; nome: string; total: number }[]).map((e) => ({ ...e, total: Number(e.total) }));
  const maxEtapa = Math.max(1, ...etapas.map((e) => e.total));
  const origens = ((origem.data ?? []) as { origem: string; total: number }[]).map((o) => ({ ...o, total: Number(o.total) }));
  const qs = `de=${de}&ate=${ate}`;

  return (
    <>
      <CabecalhoPagina titulo="Relatórios" descricao={perfil.papel === "profissional" ? "Confirmações e faltas da sua agenda." : "Confirmações, faltas, funil e origem dos clientes."} />

      <form method="get" className="mb-6 flex flex-wrap items-end gap-2">
        <label className="space-y-1 text-sm">De<Input type="date" name="de" defaultValue={de} className="h-9" /></label>
        <label className="space-y-1 text-sm">Até<Input type="date" name="ate" defaultValue={ate} className="h-9" /></label>
        <Button type="submit" variant="secondary" className="h-9">Aplicar</Button>
      </form>

      <Card className="mb-6">
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>Confirmações e faltas por serviço e profissional</CardTitle>
          <a href={`/relatorios/exportar?tipo=confirmacao&${qs}`} className={buttonVariants({ variant: "outline", size: "sm" })}><Download /> CSV</a>
        </CardHeader>
        <CardContent>
          {linhas.length === 0 ? (
            <EstadoVazio texto="Nenhum agendamento no período." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Serviço</TableHead><TableHead>Profissional</TableHead><TableHead className="text-right">Agendados</TableHead>
                    <TableHead className="text-right">Confirmação</TableHead><TableHead className="text-right">Faltas</TableHead><TableHead className="text-right">Cancelados</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {linhas.map((l, i) => {
                    const x = taxas(l);
                    return (
                      <TableRow key={i}>
                        <TableCell>{l.servico}</TableCell><TableCell>{l.profissional}</TableCell>
                        <TableCell className="text-right">{l.total}</TableCell>
                        <TableCell className="text-right">{formatarPct(x.confirmacao)}</TableCell>
                        <TableCell className="text-right">{l.faltas} <span className="text-muted-foreground">({formatarPct(x.falta)})</span></TableCell>
                        <TableCell className="text-right">{l.cancelados} <span className="text-muted-foreground">({formatarPct(x.cancelamento)})</span></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell colSpan={2} className="font-semibold">Total</TableCell>
                    <TableCell className="text-right font-semibold">{t.total}</TableCell>
                    <TableCell className="text-right font-semibold">{formatarPct(tt.confirmacao)}</TableCell>
                    <TableCell className="text-right font-semibold">{t.faltas} ({formatarPct(tt.falta)})</TableCell>
                    <TableCell className="text-right font-semibold">{t.cancelados} ({formatarPct(tt.cancelamento)})</TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
              <p className="mt-2 text-xs text-muted-foreground">Taxa de falta = faltas ÷ (concluídos + faltas). Confirmação e cancelamento são sobre o total de agendados.</p>
            </div>
          )}
        </CardContent>
      </Card>

      {perfil.papel !== "profissional" && (
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Funil (situação atual)</CardTitle>
            <a href="/relatorios/exportar?tipo=funil" className={buttonVariants({ variant: "outline", size: "sm" })}><Download /> CSV</a>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {etapas.map((e) => (
                <li key={e.etapa_id} className="text-sm">
                  <div className="mb-1 flex justify-between"><span>{e.nome}</span><span className="font-medium">{e.total}</span></div>
                  <div className="h-2 rounded-full bg-muted" role="presentation"><div className="h-2 rounded-full bg-primary" style={{ width: `${(e.total / maxEtapa) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Origem dos novos clientes</CardTitle>
            <a href={`/relatorios/exportar?tipo=origem&${qs}`} className={buttonVariants({ variant: "outline", size: "sm" })}><Download /> CSV</a>
          </CardHeader>
          <CardContent>
            {origens.length === 0 ? (
              <EstadoVazio texto="Nenhum cliente cadastrado no período." />
            ) : (
              <Table>
                <TableHeader><TableRow><TableHead>Origem</TableHead><TableHead className="text-right">Clientes</TableHead></TableRow></TableHeader>
                <TableBody>{origens.map((o) => <TableRow key={o.origem}><TableCell>{o.origem}</TableCell><TableCell className="text-right">{o.total}</TableCell></TableRow>)}</TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
      )}
    </>
  );
}
