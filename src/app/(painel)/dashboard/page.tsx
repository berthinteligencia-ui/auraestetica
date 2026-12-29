import Link from "next/link";
import { Bot, CalendarDays, Plus, QrCode, Users } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { type StatusAgendamento } from "@/modules/agenda/schema";
import { hojeLocal, localParaDate, somarDias } from "@/modules/agenda/tempo";
import { situacao } from "@/modules/whatsapp/conexao";
import { AgendaHoje, type ItemAgendaHoje, type SalaFiltro } from "./agenda-hoje";

export const metadata = { title: "Painel Geral" };

export default async function DashboardPage() {
  const perfil = await exigirPerfil();
  const supabase = await criarClienteServidor();

  const hoje = hojeLocal(perfil.fusoHorario);
  const ini = localParaDate(hoje, "00:00", perfil.fusoHorario).toISOString();
  const fim = localParaDate(somarDias(hoje, 1), "00:00", perfil.fusoHorario).toISOString();

  const [clientes, servicos, profissionais, salasRes, agHoje, funilRes, respostasIa, aguardando, conversasRes, agenteRes] = await Promise.all([
    supabase.from("clientes").select("id", { count: "exact", head: true }).is("anonimizado_em", null),
    supabase.from("servicos").select("id", { count: "exact", head: true }).eq("ativo", true),
    supabase.from("profissionais").select("id", { count: "exact", head: true }).eq("ativo", true),
    supabase.from("salas").select("id, nome").eq("ativa", true).order("nome"),
    supabase
      .from("agendamentos")
      .select("id, inicio, status, sala_id, clientes(nome), servicos(nome), profissionais(nome)")
      .gte("inicio", ini)
      .lt("inicio", fim)
      .not("status", "in", "(cancelado)")
      .order("inicio"),
    supabase.rpc("relatorio_funil"),
    // a RLS só mostra conversas a administradores e atendentes
    supabase.from("mensagens").select("id", { count: "exact", head: true }).eq("autor", "bot").gte("created_at", ini),
    supabase.from("conversas").select("id", { count: "exact", head: true }).eq("status", "aberta").not("motivo_transbordo", "is", null).gt("nao_lidas", 0),
    supabase.from("conversas").select("id, modo, nao_lidas, motivo_transbordo, ultima_mensagem_em, clientes(nome)").eq("status", "aberta").order("ultima_mensagem_em", { ascending: false }).limit(4),
    supabase.from("config_agente").select("ativo").maybeSingle(),
  ]);
  const conversas = (conversasRes.data ?? []) as unknown as { id: string; modo: "bot" | "humano"; nao_lidas: number; motivo_transbordo: string | null; ultima_mensagem_em: string; clientes: { nome: string } | null }[];
  const whatsappConectado = (await situacao(perfil.clinicaId)).status === "conectado";
  const funilPorSlug = new Map(((funilRes.data ?? []) as { slug: string; total: number }[]).map((e) => [e.slug, Number(e.total)]));

  const salas = (salasRes.data ?? []) as SalaFiltro[];
  const mapaSalas = new Map(salas.map((s) => [s.id, s.nome]));
  const horaFmt = new Intl.DateTimeFormat("pt-BR", { timeStyle: "short", timeZone: perfil.fusoHorario });
  const dataFmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "full", timeZone: perfil.fusoHorario });

  const hojeBruto = (agHoje.data ?? []) as unknown as {
    id: string;
    inicio: string;
    status: StatusAgendamento;
    sala_id: string | null;
    clientes: { nome: string } | null;
    servicos: { nome: string } | null;
    profissionais: { nome: string } | null;
  }[];

  const itensAgenda: ItemAgendaHoje[] = hojeBruto.map((a) => ({
    id: a.id,
    hora: horaFmt.format(new Date(a.inicio)),
    status: a.status,
    clienteNome: a.clientes?.nome ?? "Cliente sem nome",
    servicoNome: a.servicos?.nome ?? "Serviço",
    profissionalNome: a.profissionais?.nome ?? "Profissional",
    salaId: a.sala_id,
    salaNome: a.sala_id ? (mapaSalas.get(a.sala_id) ?? null) : null,
  }));

  const podeAgendar = PODE_EDITAR_CLIENTES.includes(perfil.papel);
  const dataHojeTexto = dataFmt.format(new Date());
  const dataCapitalizada = dataHojeTexto.charAt(0).toUpperCase() + dataHojeTexto.slice(1);

  return (
    <div className="flex flex-col gap-7">
      {/* Cabeçalho Contextual */}
      <section className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div className="space-y-1">
          <h1 className="font-heading text-[26px] font-semibold leading-tight tracking-tight text-foreground text-balance">
            Operação de hoje — {perfil.clinicaNome}
          </h1>
          <p className="text-sm text-muted-foreground">
            {dataCapitalizada} · {profissionais.count ?? 0} profissionais ativos · {salas.length}{" "}
            {salas.length === 1 ? "sala ativa" : "salas ativas"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 rounded-full bg-surface-low px-3.5 py-2 text-xs font-medium text-foreground">
            <span className={whatsappConectado ? "size-2 rounded-full bg-success" : "size-2 rounded-full bg-warning"} aria-hidden="true" />
            <span>WhatsApp {whatsappConectado ? "conectado" : "desconectado"}</span>
          </div>
          {podeAgendar && (
            <Link href="/agenda/novo" className={buttonVariants({ size: "lg" })}>
              <Plus className="size-4" aria-hidden="true" />
              Novo agendamento
            </Link>
          )}
        </div>
      </section>

      {/* Faixa de KPIs */}
      <section aria-label="Resumo operacional" className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <article className="flex h-full flex-col justify-between gap-4 rounded-2xl bg-card p-5 ring-1 ring-border/80">
          <header className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-foreground">Consultas hoje</h2>
              <p className="text-xs text-muted-foreground">
                {salas.length} {salas.length === 1 ? "sala disponível" : "salas disponíveis"}
              </p>
            </div>
            <CalendarDays className="size-5 shrink-0 text-primary" aria-hidden="true" />
          </header>
          <div className="flex items-baseline justify-between gap-2">
            <p className="font-heading text-4xl font-bold tracking-tight text-foreground tabular-nums">
              {itensAgenda.length}
            </p>
            <Link href="/agenda" className="text-xs font-medium text-primary hover:underline">
              Abrir agenda
            </Link>
          </div>
        </article>

        <article className="flex h-full flex-col justify-between gap-4 rounded-2xl bg-card p-5 ring-1 ring-border/80">
          <header className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-foreground">Clientes ativos</h2>
              <p className="text-xs text-muted-foreground">{servicos.count ?? 0} serviços cadastrados</p>
            </div>
            <Users className="size-5 shrink-0 text-primary" aria-hidden="true" />
          </header>
          <div className="flex items-baseline justify-between gap-2">
            <p className="font-heading text-4xl font-bold tracking-tight text-foreground tabular-nums">
              {clientes.count ?? 0}
            </p>
            <Link href="/clientes" className="text-xs font-medium text-primary hover:underline">
              Ver base
            </Link>
          </div>
        </article>

        {podeAgendar && (
          <article className="flex h-full flex-col justify-between gap-4 rounded-2xl bg-card p-5 ring-1 ring-border/80">
            <header className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-foreground">Respostas do assistente</h2>
                <p className="text-xs text-muted-foreground">{agenteRes.data?.ativo ? "Hoje, no WhatsApp" : "Assistente desligado"}</p>
              </div>
              <Bot className="size-5 shrink-0 text-primary" aria-hidden="true" />
            </header>
            <div className="flex items-baseline justify-between gap-2">
              <p className="font-heading text-4xl font-bold tracking-tight text-foreground tabular-nums">{respostasIa.count ?? 0}</p>
              <Link href="/conversas?f=equipe" className="text-xs font-medium text-primary hover:underline">{aguardando.count ?? 0} aguardando a equipe</Link>
            </div>
          </article>
        )}

        <article className="flex h-full flex-col justify-between gap-4 rounded-2xl bg-card p-5 ring-1 ring-border/80">
          <header className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-foreground">Receita e Pix</h2>
              <p className="text-xs text-muted-foreground">Sinais e links pagos</p>
            </div>
            <QrCode className="size-5 shrink-0 text-terracotta" aria-hidden="true" />
          </header>
          <div className="flex items-center justify-between gap-2">
            <p className="font-heading text-4xl font-bold tracking-tight text-terracotta tabular-nums">—</p>
            <span className="rounded-full bg-terracotta-container px-2.5 py-0.5 text-xs font-medium text-on-terracotta-container">
              Em breve
            </span>
          </div>
        </article>
      </section>

      {/* Grid Principal: 2 Colunas Equilibradas */}
      <section className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <AgendaHoje itens={itensAgenda} salas={salas} podeAgendar={podeAgendar} />
        </div>

        <div className="flex flex-col gap-6 lg:col-span-5">
          {podeAgendar && (
            <article className="flex flex-col gap-4 rounded-2xl bg-card p-6 ring-1 ring-border/80">
              <header className="flex items-baseline justify-between gap-2">
                <h2 className="font-heading text-xl font-semibold tracking-tight text-foreground">Conversas recentes</h2>
                <Link href="/conversas" className="text-xs font-medium text-primary hover:underline">Ver todas</Link>
              </header>
              {conversas.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nenhuma conversa aberta.{" "}
                  {!whatsappConectado && perfil.papel === "admin" && <Link href="/configuracoes/whatsapp" className="font-medium text-primary hover:underline">Conectar o WhatsApp</Link>}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {conversas.map((c) => (
                    <li key={c.id}>
                      <Link href={`/conversas?c=${c.id}`} className="flex items-center justify-between gap-3 rounded-xl bg-surface-low px-4 py-3 hover:bg-surface-container">
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-foreground">{c.clientes?.nome}</span>
                          <span className={c.motivo_transbordo ? "block text-xs font-medium text-warning" : "block text-xs text-muted-foreground"}>
                            {c.motivo_transbordo ? "Precisa de atendimento" : c.modo === "bot" ? "Com o assistente" : "Com a equipe"}
                          </span>
                        </span>
                        <time dateTime={c.ultima_mensagem_em} className="font-mono text-xs text-muted-foreground tabular-nums">{horaFmt.format(new Date(c.ultima_mensagem_em))}</time>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          )}

          {/* Funil CRM (dados reais) */}
          <article className="flex flex-col gap-4 rounded-2xl bg-card p-6 ring-1 ring-border/80">
            <header className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-heading text-xl font-semibold tracking-tight text-foreground">Funil de clientes</h2>
                <p className="text-xs text-muted-foreground">Situação atual da base</p>
              </div>
            </header>

            <div className="grid grid-cols-4 gap-2 text-center">
              {(
                [
                  ["novo", "Novos"],
                  ["em_conversa", "Em conversa"],
                  ["agendado", "Agendados"],
                  ["recorrente", "Recorrentes"],
                ] as const
              ).map(([slug, rotulo]) => (
                <div key={slug} className={slug === "recorrente" ? "flex flex-col gap-1 rounded-xl bg-success-container p-3" : "flex flex-col gap-1 rounded-xl bg-surface-low p-3"}>
                  <span className={slug === "recorrente" ? "font-heading text-lg font-semibold text-on-success-container tabular-nums" : "font-heading text-lg font-semibold text-foreground tabular-nums"}>
                    {funilPorSlug.get(slug) ?? 0}
                  </span>
                  <span className={slug === "recorrente" ? "text-xs text-on-success-container" : "text-xs text-muted-foreground"}>{rotulo}</span>
                </div>
              ))}
            </div>

            <footer className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground">
              <span>{funilPorSlug.get("compareceu") ?? 0} compareceram · {funilPorSlug.get("perdido") ?? 0} perdidos</span>
              {podeAgendar ? (
                <Link href="/funil" className="font-medium text-primary hover:underline">Abrir funil</Link>
              ) : (
                <Link href="/relatorios" className="font-medium text-primary hover:underline">Ver relatórios</Link>
              )}
            </footer>
          </article>
        </div>
      </section>
    </div>
  );
}
