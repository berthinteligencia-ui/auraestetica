import Link from "next/link";
import { RefreshCw, RotateCcw, Check } from "lucide-react";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { soTelas } from "@/lib/modo";
import { criarClienteServidor } from "@/lib/supabase/server";
import { processarAgora, reenviarLembrete, resolverPendencia } from "@/modules/lembretes/actions";

export const metadata = { title: "Lembretes" };

const STATUS = {
  pendente: { rotulo: "Na fila", variante: "secondary" },
  enviando: { rotulo: "Enviando", variante: "secondary" },
  enviado: { rotulo: "Enviado", variante: "default" },
  falhou: { rotulo: "Falhou", variante: "destructive" },
  ignorado: { rotulo: "Ignorado", variante: "outline" },
} as const;
const RESPOSTA: Record<string, string> = { confirmou: "Confirmou", remarcar: "Pediu para remarcar", cancelou: "Cancelou", nota: "Nota", superada: "—" };
const MOTIVO: Record<string, string> = {
  consulta_invalida_ou_atrasada: "Consulta encerrada, muito próxima ou envio atrasado",
  sem_consentimento_whatsapp: "Cliente não aceita mensagens de WhatsApp",
  cliente_anonimizado: "Cliente anonimizado",
  interrompido: "Interrompido durante o envio (não foi reenviado para evitar duplicidade)",
};

type Linha = {
  id: string;
  tipo: "lembrete" | "pesquisa";
  enviar_em: string;
  status: keyof typeof STATUS;
  erro: string | null;
  resposta: string | null;
  resposta_nota: number | null;
  resolvido_em: string | null;
  agendamento_id: string;
  clientes: { nome: string } | null;
  agendamentos: { inicio: string; status: string } | null;
};

export default async function LembretesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; reservados?: string; enviados?: string; falhas?: string; erro?: string; reenfileirado?: string; resolvido?: string }>;
}) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const sp = await searchParams;
  const supabase = await criarClienteServidor();

  let q = supabase
    .from("lembretes")
    .select("id, tipo, enviar_em, status, erro, resposta, resposta_nota, resolvido_em, agendamento_id, clientes(nome), agendamentos(inicio, status)")
    .order("enviar_em", { ascending: false })
    .limit(150);
  if (sp.status && sp.status in STATUS) q = q.eq("status", sp.status);
  const { data } = await q;
  const lista = (data ?? []) as unknown as Linha[];
  const pendencias = lista.filter((l) => l.resposta === "remarcar" && !l.resolvido_em);

  const [pend, enviados, falhas, confirmados] = await Promise.all([
    supabase.from("lembretes").select("id", { count: "exact", head: true }).eq("status", "pendente"),
    supabase.from("lembretes").select("id", { count: "exact", head: true }).eq("status", "enviado"),
    supabase.from("lembretes").select("id", { count: "exact", head: true }).eq("status", "falhou"),
    supabase.from("lembretes").select("id", { count: "exact", head: true }).eq("resposta", "confirmou"),
  ]);
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });
  const admin = PODE_ADMINISTRAR.includes(perfil.papel);

  const cartoes = [
    { t: "Na fila", v: pend.count ?? 0 },
    { t: "Enviados", v: enviados.count ?? 0 },
    { t: "Confirmaram", v: confirmados.count ?? 0 },
    { t: "Falhas", v: falhas.count ?? 0 },
  ];

  return (
    <>
      <CabecalhoPagina
        titulo="Lembretes"
        descricao="Acompanhe os lembretes enviados por WhatsApp e as respostas dos clientes."
        acoes={
          <>
            {admin && !soTelas() && (
              <form action={processarAgora}>
                <Button type="submit" variant="outline"><RefreshCw /> Processar agora</Button>
              </form>
            )}
            {admin && <Link href="/configuracoes/lembretes" className={buttonVariants({ variant: "outline" })}>Configurar</Link>}
          </>
        }
      />

      {sp.enviados !== undefined && (
        <p role="status" className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm">
          Processado: {sp.reservados} reservados, {sp.enviados} enviados, {sp.falhas} com falha.
        </p>
      )}
      {sp.reenfileirado && <p role="status" className="mb-4 rounded-lg border px-3 py-2 text-sm">Lembrete colocado na fila para reenvio.</p>}
      {sp.resolvido && <p role="status" className="mb-4 rounded-lg border px-3 py-2 text-sm">Pendência marcada como resolvida.</p>}
      {sp.erro && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{sp.erro}</p>}

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        {cartoes.map((c) => (
          <div key={c.t} className="rounded-xl border p-3">
            <p className="text-xs text-muted-foreground">{c.t}</p>
            <p className="text-2xl font-semibold tabular-nums">{c.v}</p>
          </div>
        ))}
      </div>
      <p className="mb-6 text-xs text-muted-foreground">Status de “entregue” e “lido” ainda não são acompanhados nesta versão.</p>

      {pendencias.length > 0 && (
        <section className="mb-8 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4">
          <h2 className="mb-2 text-base font-semibold">Pedidos de remarcação ({pendencias.length})</h2>
          <ul className="divide-y text-sm">
            {pendencias.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <strong>{p.clientes?.nome}</strong> pediu para remarcar a consulta de {p.agendamentos ? fmt.format(new Date(p.agendamentos.inicio)) : "—"}
                </span>
                <span className="flex gap-2">
                  <Link href={`/agenda/${p.agendamento_id}`} className={buttonVariants({ size: "sm" })}>Abrir consulta</Link>
                  <form action={resolverPendencia.bind(null, p.id)}>
                    <Button type="submit" size="sm" variant="outline"><Check /> Resolvido</Button>
                  </form>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <nav aria-label="Filtro por status" className="mb-3 flex flex-wrap gap-1.5 text-sm">
        <Link href="/lembretes" className={buttonVariants({ size: "sm", variant: sp.status ? "outline" : "default" })}>Todos</Link>
        {(Object.keys(STATUS) as (keyof typeof STATUS)[]).map((s) => (
          <Link key={s} href={`/lembretes?status=${s}`} className={buttonVariants({ size: "sm", variant: sp.status === s ? "default" : "outline" })}>
            {STATUS[s].rotulo}
          </Link>
        ))}
      </nav>

      {lista.length === 0 ? (
        <EstadoVazio texto="Nenhum lembrete ainda. Ative o envio em Configurar e crie agendamentos futuros." />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Envio previsto</TableHead>
                <TableHead>Cliente</TableHead>
                <TableHead>Consulta</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Resposta</TableHead>
                <TableHead className="w-12"><span className="sr-only">Reenviar</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lista.map((l) => {
                const s = STATUS[l.status];
                return (
                  <TableRow key={l.id}>
                    <TableCell className="whitespace-nowrap">
                      {fmt.format(new Date(l.enviar_em))}
                      {l.tipo === "pesquisa" && <span className="block text-xs text-muted-foreground">Pesquisa</span>}
                    </TableCell>
                    <TableCell>{l.clientes?.nome ?? "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Link href={`/agenda/${l.agendamento_id}`} className="hover:underline">{l.agendamentos ? fmt.format(new Date(l.agendamentos.inicio)) : "—"}</Link>
                    </TableCell>
                    <TableCell>
                      <Badge variant={s.variante}>{s.rotulo}</Badge>
                      {l.erro && <span className="block max-w-64 text-xs text-muted-foreground">{MOTIVO[l.erro] ?? l.erro}</span>}
                    </TableCell>
                    <TableCell className="text-sm">
                      {l.resposta ? `${RESPOSTA[l.resposta] ?? l.resposta}${l.resposta === "nota" ? ` ${l.resposta_nota}` : ""}` : l.status === "enviado" ? "Sem resposta" : "—"}
                    </TableCell>
                    <TableCell>
                      {["falhou", "ignorado", "enviado"].includes(l.status) && (
                        <form action={reenviarLembrete.bind(null, l.id)}>
                          <Button type="submit" variant="ghost" size="icon-sm" aria-label="Reenviar lembrete"><RotateCcw /></Button>
                        </form>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
