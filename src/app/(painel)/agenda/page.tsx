import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { COR_STATUS_AG, ROTULO_STATUS_AG, STATUS_AGENDAMENTO, type StatusAgendamento } from "@/modules/agenda/schema";
import {
  diasDoCalendarioMes,
  ehDataValida,
  hhmmParaMinutos,
  hojeLocal,
  inicioDaSemana,
  localParaDate,
  NOMES_DIAS,
  partesLocais,
  rotuloDia,
  rotuloMes,
  somarDias,
  somarMeses,
} from "@/modules/agenda/tempo";
import { GradeAgenda, type ColunaGrade, type EventoGrade } from "./grade";

export const metadata = { title: "Agenda" };

type Visao = "dia" | "semana" | "mes";
type Prof = { id: string; nome: string; cor: string; usuario_id: string | null };
type Sala = { id: string; nome: string };
type Horario = { profissional_id: string; dia_semana: number; hora_inicio: string; hora_fim: string };
type Bloqueio = { profissional_id: string | null; sala_id: string | null; inicio: string; fim: string; tipo: string; motivo: string | null };
type Ag = {
  id: string;
  inicio: string;
  fim: string;
  status: StatusAgendamento;
  encaixe: boolean;
  profissional_id: string;
  sala_id: string | null;
  clientes: { nome: string } | null;
  servicos: { nome: string } | null;
  profissionais: { nome: string; cor: string } | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function unirIntervalos(lista: [number, number][]): [number, number][] {
  const ord = [...lista].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [a, b] of ord) {
    const ult = out[out.length - 1];
    if (ult && a <= ult[1]) ult[1] = Math.max(ult[1], b);
    else out.push([a, b]);
  }
  return out;
}

export default async function AgendaPage({
  searchParams,
}: {
  searchParams: Promise<{ visao?: string; data?: string; agrupar?: string; prof?: string; sala?: string; salvo?: string }>;
}) {
  const perfil = await exigirPerfil();
  const sp = await searchParams;
  const tz = perfil.fusoHorario;
  const hoje = hojeLocal(tz);
  const data = ehDataValida(sp.data) ? sp.data : hoje;
  const visao: Visao = sp.visao === "semana" || sp.visao === "mes" ? sp.visao : "dia";
  const agrupar = sp.agrupar === "sala" ? "sala" : "profissional";
  const podeEditar = PODE_EDITAR_CLIENTES.includes(perfil.papel);

  const supabase = await criarClienteServidor();
  const [profsR, salasR, cfgR, horR] = await Promise.all([
    supabase.from("profissionais").select("id, nome, cor, usuario_id").eq("ativo", true).order("nome"),
    supabase.from("salas").select("id, nome").eq("ativa", true).order("nome"),
    supabase.from("config_agenda").select("slot_min").eq("clinica_id", perfil.clinicaId).maybeSingle(),
    supabase.from("horarios_trabalho").select("profissional_id, dia_semana, hora_inicio, hora_fim"),
  ]);
  const todosProfs = (profsR.data ?? []) as Prof[];
  const salas = (salasR.data ?? []) as Sala[];
  const horarios = (horR.data ?? []) as Horario[];
  const slotMin = (cfgR.data?.slot_min as number | undefined) ?? 15;

  // Profissional logado só enxerga a própria coluna
  const meuProf = perfil.papel === "profissional" ? todosProfs.find((p) => p.usuario_id === perfil.id) : undefined;
  const profs = perfil.papel === "profissional" ? (meuProf ? [meuProf] : []) : todosProfs;
  const profFiltro = sp.prof && UUID.test(sp.prof) && profs.some((p) => p.id === sp.prof) ? sp.prof : null;
  const salaFiltro = sp.sala && UUID.test(sp.sala) && salas.some((s) => s.id === sp.sala) ? sp.sala : null;

  // período exibido
  const dias = visao === "dia" ? [data] : visao === "semana" ? Array.from({ length: 7 }, (_, i) => somarDias(inicioDaSemana(data), i)) : diasDoCalendarioMes(data);
  const periodoIni = localParaDate(dias[0], "00:00", tz);
  const periodoFim = localParaDate(somarDias(dias[dias.length - 1], 1), "00:00", tz);

  const [agR, blR] = await Promise.all([
    supabase
      .from("agendamentos")
      .select("id, inicio, fim, status, encaixe, profissional_id, sala_id, clientes(nome), servicos(nome), profissionais(nome, cor)")
      .neq("status", "cancelado")
      .lt("inicio", periodoFim.toISOString())
      .gt("fim", periodoIni.toISOString())
      .order("inicio")
      .limit(3000),
    supabase.from("bloqueios").select("profissional_id, sala_id, inicio, fim, tipo, motivo").lt("inicio", periodoFim.toISOString()).gt("fim", periodoIni.toISOString()),
  ]);
  const ags = ((agR.data ?? []) as unknown as Ag[]).filter((a) => (!profFiltro || a.profissional_id === profFiltro) && (!salaFiltro || a.sala_id === salaFiltro));
  const bloqueios = (blR.data ?? []) as Bloqueio[];

  const url = (o: { visao?: Visao; data?: string }) => {
    const p = new URLSearchParams({ visao: o.visao ?? visao, data: o.data ?? data });
    if (agrupar === "sala") p.set("agrupar", "sala");
    if (profFiltro) p.set("prof", profFiltro);
    if (salaFiltro) p.set("sala", salaFiltro);
    return `/agenda?${p}`;
  };

  const passo = visao === "dia" ? 1 : 7;
  const anterior = visao === "mes" ? somarMeses(data, -1) : somarDias(data, -passo);
  const proximo = visao === "mes" ? somarMeses(data, 1) : somarDias(data, passo);
  const titulo = visao === "dia" ? rotuloDia(data) : visao === "semana" ? `${rotuloDia(dias[0])} – ${rotuloDia(dias[6])}` : rotuloMes(data);

  // ---------- montagem das colunas (dia/semana) ----------
  const eventoDe = (a: Ag): EventoGrade & { dia: string } => {
    const p = partesLocais(a.inicio, tz);
    const dur = Math.max(5, Math.min((new Date(a.fim).getTime() - new Date(a.inicio).getTime()) / 60000, 1440 - p.minutos));
    return {
      id: a.id,
      dia: p.data,
      ini: p.minutos,
      dur,
      status: a.status,
      cliente: a.clientes?.nome ?? "—",
      servico: a.servicos?.nome ?? "—",
      profissional: a.profissionais?.nome ?? "—",
      cor: a.profissionais?.cor ?? "#64748b",
      encaixe: a.encaixe,
    };
  };
  const eventos = ags.map(eventoDe);

  const expedienteDe = (profIds: string[], dow: number): [number, number][] =>
    unirIntervalos(horarios.filter((h) => profIds.includes(h.profissional_id) && h.dia_semana === dow).map((h) => [hhmmParaMinutos(h.hora_inicio.slice(0, 5)), hhmmParaMinutos(h.hora_fim.slice(0, 5))]));

  const bloqueiosDe = (dia: string, quem: { prof?: string | null; sala?: string | null }) => {
    const ini = localParaDate(dia, "00:00", tz).getTime();
    const fim = localParaDate(somarDias(dia, 1), "00:00", tz).getTime();
    return bloqueios
      .filter((b) => {
        const global = !b.profissional_id && !b.sala_id;
        return global || (quem.prof && b.profissional_id === quem.prof) || (quem.sala && b.sala_id === quem.sala);
      })
      .filter((b) => new Date(b.inicio).getTime() < fim && new Date(b.fim).getTime() > ini)
      .map((b) => ({
        ini: Math.max(0, (new Date(b.inicio).getTime() - ini) / 60000),
        fim: Math.min(1440, (new Date(b.fim).getTime() - ini) / 60000),
        rotulo: b.motivo || b.tipo,
      }));
  };

  let colunas: ColunaGrade[] = [];
  if (visao === "dia") {
    const dow = new Date(`${data}T12:00:00Z`).getUTCDay();
    if (agrupar === "profissional") {
      colunas = (profFiltro ? profs.filter((p) => p.id === profFiltro) : profs).map((p) => ({
        chave: p.id,
        rotulo: p.nome,
        data,
        profissionalId: p.id,
        salaId: salaFiltro,
        hoje: data === hoje,
        eventos: eventos.filter((e) => ags.find((a) => a.id === e.id)?.profissional_id === p.id),
        expedientes: expedienteDe([p.id], dow),
        bloqueios: bloqueiosDe(data, { prof: p.id, sala: salaFiltro }),
      }));
    } else {
      const ids = profFiltro ? [profFiltro] : profs.map((p) => p.id);
      const lista = [...(salaFiltro ? salas.filter((s) => s.id === salaFiltro) : salas), { id: "", nome: "Sem sala" }];
      colunas = lista
        .map((s) => ({
          chave: s.id || "sem-sala",
          rotulo: s.nome,
          data,
          profissionalId: profFiltro,
          salaId: s.id || null,
          hoje: data === hoje,
          eventos: eventos.filter((e) => (ags.find((a) => a.id === e.id)?.sala_id ?? "") === s.id),
          expedientes: s.id ? expedienteDe(ids, dow) : [],
          bloqueios: s.id ? bloqueiosDe(data, { sala: s.id }) : [],
        }))
        .filter((c) => c.chave !== "sem-sala" || c.eventos.length > 0);
    }
  } else if (visao === "semana") {
    const ids = profFiltro ? [profFiltro] : profs.map((p) => p.id);
    colunas = dias.map((d) => ({
      chave: d,
      rotulo: rotuloDia(d),
      data: d,
      profissionalId: profFiltro,
      salaId: salaFiltro,
      hoje: d === hoje,
      eventos: eventos.filter((e) => e.dia === d),
      expedientes: expedienteDe(ids, new Date(`${d}T12:00:00Z`).getUTCDay()),
      bloqueios: bloqueiosDe(d, { prof: profFiltro, sala: salaFiltro }),
    }));
  }

  // faixa de horas exibida
  let inicioMin = 7 * 60;
  let fimMin = 19 * 60;
  if (colunas.length) {
    const marcos = colunas.flatMap((c) => [...c.expedientes.flat(), ...c.eventos.flatMap((e) => [e.ini, e.ini + e.dur])]);
    if (marcos.length) {
      inicioMin = Math.max(0, Math.floor((Math.min(...marcos) - 30) / 60) * 60);
      fimMin = Math.min(1440, Math.ceil((Math.max(...marcos) + 30) / 60) * 60);
      if (fimMin - inicioMin < 6 * 60) fimMin = Math.min(1440, inicioMin + 6 * 60);
    }
  }

  // ---------- visão mensal ----------
  const porDia = new Map<string, Ag[]>();
  if (visao === "mes") for (const a of ags) {
    const d = partesLocais(a.inicio, tz).data;
    porDia.set(d, [...(porDia.get(d) ?? []), a]);
  }
  const mesAtual = data.slice(0, 7);

  return (
    <>
      <CabecalhoPagina
        titulo="Agenda"
        descricao={perfil.papel === "profissional" ? "Seus atendimentos." : "Atendimentos por profissional e por sala. Arraste um agendamento para remarcar."}
        acoes={
          podeEditar && (
            <Link href={`/agenda/novo?data=${data}`} className={buttonVariants()}>
              <Plus /> Novo agendamento
            </Link>
          )
        }
      />
      {sp.salvo === "1" && <p role="status" className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700">Salvo com sucesso.</p>}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Link href={url({ data: anterior })} aria-label="Anterior" className={buttonVariants({ variant: "outline", size: "icon" })}><ChevronLeft /></Link>
          <Link href={url({ data: hoje })} className={buttonVariants({ variant: "outline" })}>Hoje</Link>
          <Link href={url({ data: proximo })} aria-label="Próximo" className={buttonVariants({ variant: "outline", size: "icon" })}><ChevronRight /></Link>
        </div>
        <h2 className="min-w-40 text-lg font-semibold capitalize">{titulo}</h2>
        <div className="ml-auto flex overflow-hidden rounded-lg border" role="tablist" aria-label="Visão">
          {(["dia", "semana", "mes"] as const).map((v) => (
            <Link key={v} href={url({ visao: v })} role="tab" aria-selected={visao === v} className={cn("px-3 py-1.5 text-sm", visao === v ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
              {v === "dia" ? "Dia" : v === "semana" ? "Semana" : "Mês"}
            </Link>
          ))}
        </div>
      </div>

      <form method="get" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <input type="hidden" name="visao" value={visao} />
        <input type="hidden" name="data" value={data} />
        {visao === "dia" && (
          <select name="agrupar" defaultValue={agrupar} aria-label="Agrupar por" className="h-8 rounded-lg border border-input bg-transparent px-2.5 dark:bg-input/30">
            <option value="profissional">Colunas: profissionais</option>
            <option value="sala">Colunas: salas</option>
          </select>
        )}
        {perfil.papel !== "profissional" && (
          <select name="prof" defaultValue={profFiltro ?? ""} aria-label="Profissional" className="h-8 rounded-lg border border-input bg-transparent px-2.5 dark:bg-input/30">
            <option value="">Todos os profissionais</option>
            {profs.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
          </select>
        )}
        <select name="sala" defaultValue={salaFiltro ?? ""} aria-label="Sala" className="h-8 rounded-lg border border-input bg-transparent px-2.5 dark:bg-input/30">
          <option value="">Todas as salas</option>
          {salas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}
        </select>
        <Button type="submit" variant="secondary" size="sm">Aplicar</Button>
      </form>

      {visao !== "mes" ? (
        colunas.length === 0 ? (
          <p className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
            {perfil.papel === "profissional" && !meuProf ? "Seu usuário ainda não está vinculado a um profissional. Peça ao administrador." : "Nenhuma coluna para exibir. Cadastre profissionais e salas."}
          </p>
        ) : (
          <GradeAgenda
            colunas={colunas}
            inicioMin={inicioMin}
            fimMin={fimMin}
            slotMin={slotMin}
            agoraMin={partesLocais(new Date(), tz).minutos}
            podeEditar={podeEditar}
            agrupaPor={visao === "semana" ? "dia" : agrupar}
          />
        )
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <div className="grid min-w-[680px] grid-cols-7 text-xs">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => <div key={d} className="border-b bg-muted/50 px-2 py-1.5 text-center font-medium">{NOMES_DIAS[d]}</div>)}
            {dias.map((d) => {
              const lista = porDia.get(d) ?? [];
              const foraMes = !d.startsWith(mesAtual);
              return (
                <Link key={d} href={url({ visao: "dia", data: d })} className={cn("min-h-24 border-b border-r p-1.5 transition-colors hover:bg-muted/50", foraMes && "bg-muted/30 text-muted-foreground", d === hoje && "bg-primary/5")}>
                  <span className={cn("mb-1 inline-flex size-6 items-center justify-center rounded-full text-xs", d === hoje && "bg-primary text-primary-foreground")}>{Number(d.slice(8))}</span>
                  {lista.length > 0 && <Badge variant="secondary" className="ml-1">{lista.length}</Badge>}
                  <ul className="mt-1 space-y-0.5">
                    {lista.slice(0, 3).map((a) => (
                      <li key={a.id} className={cn("truncate rounded border-l-2 px-1", COR_STATUS_AG[a.status])} style={{ borderLeftColor: a.profissionais?.cor }}>
                        {partesLocais(a.inicio, tz).hhmm} {a.clientes?.nome}
                      </li>
                    ))}
                    {lista.length > 3 && <li className="px-1 text-muted-foreground">+{lista.length - 3} mais</li>}
                  </ul>
                </Link>
              );
            })}
          </div>
        </div>
      )}

      <ul className="mt-4 flex flex-wrap gap-2 text-xs" aria-label="Legenda">
        {STATUS_AGENDAMENTO.filter((s) => s !== "cancelado").map((s) => (
          <li key={s} className={cn("rounded border-l-4 px-2 py-0.5", COR_STATUS_AG[s])}>{ROTULO_STATUS_AG[s]}</li>
        ))}
      </ul>
    </>
  );
}
