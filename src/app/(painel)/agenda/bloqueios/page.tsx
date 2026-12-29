import { Trash2 } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { removerBloqueio } from "@/modules/agenda/actions";
import { ROTULO_TIPO_BLOQUEIO, TIPOS_BLOQUEIO } from "@/modules/agenda/schema";
import { hojeLocal } from "@/modules/agenda/tempo";
import { FormBloqueio } from "./form-bloqueio";

export const metadata = { title: "Bloqueios e folgas" };

type Linha = {
  id: string;
  inicio: string;
  fim: string;
  tipo: (typeof TIPOS_BLOQUEIO)[number];
  motivo: string | null;
  profissionais: { nome: string } | null;
  salas: { nome: string } | null;
};

export default async function BloqueiosPage({ searchParams }: { searchParams: Promise<{ salvo?: string }> }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const { salvo } = await searchParams;
  const supabase = await criarClienteServidor();
  const [blR, profsR, salasR] = await Promise.all([
    supabase.from("bloqueios").select("id, inicio, fim, tipo, motivo, profissionais(nome), salas(nome)").gt("fim", new Date().toISOString()).order("inicio").limit(200),
    supabase.from("profissionais").select("id, nome").eq("ativo", true).order("nome"),
    supabase.from("salas").select("id, nome").eq("ativa", true).order("nome"),
  ]);
  const lista = (blR.data ?? []) as unknown as Linha[];
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });

  return (
    <>
      <CabecalhoPagina titulo="Bloqueios e folgas" descricao="Horários em que ninguém pode ser agendado (feriados, folgas, manutenção). O agente de IA também respeita." />
      <AvisoSalvo mostrar={salvo === "1"} />
      <div className="space-y-8">
        <FormBloqueio profissionais={profsR.data ?? []} salas={salasR.data ?? []} hoje={hojeLocal(perfil.fusoHorario)} />
        <section>
          <h2 className="mb-2 text-base font-semibold">Próximos bloqueios</h2>
          {lista.length === 0 ? (
            <EstadoVazio texto="Nenhum bloqueio futuro." />
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Período</TableHead>
                    <TableHead>Tipo</TableHead>
                    <TableHead>Quem</TableHead>
                    <TableHead>Motivo</TableHead>
                    <TableHead className="w-12"><span className="sr-only">Remover</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lista.map((b) => (
                    <TableRow key={b.id}>
                      <TableCell className="whitespace-nowrap">{fmt.format(new Date(b.inicio))} → {fmt.format(new Date(b.fim))}</TableCell>
                      <TableCell><Badge variant="secondary">{ROTULO_TIPO_BLOQUEIO[b.tipo]}</Badge></TableCell>
                      <TableCell>{[b.profissionais?.nome, b.salas?.nome].filter(Boolean).join(" · ") || "Toda a clínica"}</TableCell>
                      <TableCell>{b.motivo ?? "—"}</TableCell>
                      <TableCell>
                        <form action={removerBloqueio.bind(null, b.id)}>
                          <Button type="submit" variant="ghost" size="icon-sm" aria-label="Remover bloqueio"><Trash2 /></Button>
                        </form>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
