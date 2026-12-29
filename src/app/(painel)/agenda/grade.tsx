"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { arrastarAgendamento } from "@/modules/agenda/actions";
import { COR_STATUS_AG, ROTULO_STATUS_AG, type StatusAgendamento } from "@/modules/agenda/schema";
import { minutosParaHhmm } from "@/modules/agenda/tempo";

export type EventoGrade = {
  id: string;
  ini: number; // minutos desde 00:00 (fuso da clínica)
  dur: number; // minutos
  status: StatusAgendamento;
  cliente: string;
  servico: string;
  profissional: string;
  cor: string; // cor do profissional
  encaixe: boolean;
};

export type ColunaGrade = {
  chave: string;
  rotulo: string;
  sub?: string;
  data: string; // YYYY-MM-DD
  profissionalId: string | null;
  salaId: string | null;
  hoje: boolean;
  eventos: EventoGrade[];
  expedientes: [number, number][];
  bloqueios: { ini: number; fim: number; rotulo: string }[];
};

const PX_POR_MIN = 1.15;
const ALTURA_MIN_EVENTO = 22;

/** Distribui eventos sobrepostos lado a lado (faixas) dentro de um mesmo conjunto de sobreposição. */
function layoutFaixas(eventos: EventoGrade[]) {
  const ordenados = [...eventos].sort((a, b) => a.ini - b.ini || b.dur - a.dur);
  const resultado = new Map<string, { faixa: number; total: number }>();
  let grupo: { ev: EventoGrade; faixa: number }[] = [];
  let fimGrupo = -1;
  const fechar = () => {
    const total = grupo.reduce((m, g) => Math.max(m, g.faixa + 1), 1);
    grupo.forEach((g) => resultado.set(g.ev.id, { faixa: g.faixa, total }));
    grupo = [];
  };
  for (const ev of ordenados) {
    if (grupo.length && ev.ini >= fimGrupo) {
      fechar();
      fimGrupo = -1;
    }
    const usadas = new Set(grupo.filter((g) => g.ev.ini + g.ev.dur > ev.ini).map((g) => g.faixa));
    let faixa = 0;
    while (usadas.has(faixa)) faixa++;
    grupo.push({ ev, faixa });
    fimGrupo = Math.max(fimGrupo, ev.ini + Math.max(ev.dur, 15));
  }
  if (grupo.length) fechar();
  return resultado;
}

export function GradeAgenda({
  colunas,
  inicioMin,
  fimMin,
  slotMin,
  agoraMin,
  podeEditar,
  agrupaPor,
}: {
  colunas: ColunaGrade[];
  inicioMin: number;
  fimMin: number;
  slotMin: number;
  agoraMin: number | null;
  podeEditar: boolean;
  agrupaPor: "profissional" | "sala" | "dia";
}) {
  const router = useRouter();
  const [, iniciar] = useTransition();
  const arrasto = useRef<{ id: string; offsetMin: number } | null>(null);
  const [alvo, setAlvo] = useState<{ chave: string; min: number } | null>(null);

  const altura = (fimMin - inicioMin) * PX_POR_MIN;
  const horas: number[] = [];
  for (let h = Math.ceil(inicioMin / 60); h * 60 < fimMin; h++) horas.push(h);

  const minutoDoPonteiro = (e: React.DragEvent | React.MouseEvent, el: HTMLElement, offsetMin = 0) => {
    const y = e.clientY - el.getBoundingClientRect().top;
    const bruto = inicioMin + y / PX_POR_MIN - offsetMin;
    return Math.min(Math.max(Math.round(bruto / slotMin) * slotMin, inicioMin), fimMin - slotMin);
  };

  const soltar = (e: React.DragEvent<HTMLDivElement>, col: ColunaGrade) => {
    e.preventDefault();
    const a = arrasto.current;
    arrasto.current = null;
    setAlvo(null);
    if (!a) return;
    const min = minutoDoPonteiro(e, e.currentTarget, a.offsetMin);
    const hora = minutosParaHhmm(min);
    iniciar(async () => {
      const r = await arrastarAgendamento(a.id, col.data, hora, col.profissionalId, agrupaPor === "sala" ? col.salaId : null);
      if (r.ok) toast.success(`${r.mensagem} (${hora})`);
      else toast.error(r.mensagem);
      router.refresh();
    });
  };

  const clicarVazio = (e: React.MouseEvent<HTMLDivElement>, col: ColunaGrade) => {
    if (!podeEditar || (e.target as HTMLElement).closest("a")) return;
    const hora = minutosParaHhmm(minutoDoPonteiro(e, e.currentTarget));
    const p = new URLSearchParams({ data: col.data, hora });
    if (col.profissionalId) p.set("profissional", col.profissionalId);
    if (col.salaId) p.set("sala", col.salaId);
    router.push(`/agenda/novo?${p}`);
  };

  return (
    <div className="overflow-x-auto rounded-lg border bg-background">
      <div className="flex" style={{ minWidth: 56 + colunas.length * 150 }}>
        {/* escala de horas */}
        <div className="sticky left-0 z-20 w-14 shrink-0 border-r bg-background">
          <div className="h-12 border-b" />
          <div className="relative" style={{ height: altura }}>
            {horas.map((h) => (
              <span key={h} className="absolute right-1.5 -translate-y-1/2 text-[11px] text-muted-foreground" style={{ top: (h * 60 - inicioMin) * PX_POR_MIN }}>
                {String(h).padStart(2, "0")}:00
              </span>
            ))}
          </div>
        </div>

        {colunas.map((col) => {
          const faixas = layoutFaixas(col.eventos);
          return (
            <div key={col.chave} className="min-w-[150px] flex-1 border-r last:border-r-0">
              <div className={cn("flex h-12 flex-col items-center justify-center border-b px-1 text-center", col.hoje && "bg-primary/5")}>
                <span className={cn("truncate text-sm font-medium", col.hoje && "text-primary")}>{col.rotulo}</span>
                {col.sub && <span className="truncate text-[11px] text-muted-foreground">{col.sub}</span>}
              </div>
              <div
                className={cn("relative bg-muted/60", podeEditar && "cursor-cell")}
                style={{ height: altura }}
                onClick={(e) => clicarVazio(e, col)}
                onDragOver={(e) => {
                  if (!arrasto.current) return;
                  e.preventDefault();
                  setAlvo({ chave: col.chave, min: minutoDoPonteiro(e, e.currentTarget, arrasto.current.offsetMin) });
                }}
                onDragLeave={() => setAlvo((x) => (x?.chave === col.chave ? null : x))}
                onDrop={(e) => soltar(e, col)}
              >
                {/* expediente (área clara) */}
                {col.expedientes.map(([a, b], i) => (
                  <div key={i} className="absolute inset-x-0 bg-background" style={{ top: (a - inicioMin) * PX_POR_MIN, height: (b - a) * PX_POR_MIN }} />
                ))}
                {/* linhas de hora */}
                {horas.map((h) => (
                  <div key={h} className="pointer-events-none absolute inset-x-0 border-t border-border/60" style={{ top: (h * 60 - inicioMin) * PX_POR_MIN }} />
                ))}
                {/* bloqueios */}
                {col.bloqueios.map((b, i) => (
                  <div
                    key={i}
                    title={b.rotulo}
                    className="pointer-events-none absolute inset-x-0 overflow-hidden border-y border-rose-300 bg-[repeating-linear-gradient(45deg,transparent,transparent_6px,rgba(244,63,94,0.15)_6px,rgba(244,63,94,0.15)_12px)] px-1 text-[10px] text-rose-700"
                    style={{ top: (Math.max(b.ini, inicioMin) - inicioMin) * PX_POR_MIN, height: (Math.min(b.fim, fimMin) - Math.max(b.ini, inicioMin)) * PX_POR_MIN }}
                  >
                    {b.rotulo}
                  </div>
                ))}
                {/* agora */}
                {col.hoje && agoraMin !== null && agoraMin >= inicioMin && agoraMin <= fimMin && (
                  <div className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-red-500" style={{ top: (agoraMin - inicioMin) * PX_POR_MIN }} />
                )}
                {/* marcador de destino do arrastar */}
                {alvo?.chave === col.chave && (
                  <div className="pointer-events-none absolute inset-x-0 z-20 border-t-2 border-dashed border-primary" style={{ top: (alvo.min - inicioMin) * PX_POR_MIN }}>
                    <span className="absolute -top-2.5 right-1 rounded bg-primary px-1 text-[10px] text-primary-foreground">{minutosParaHhmm(alvo.min)}</span>
                  </div>
                )}
                {/* eventos */}
                {col.eventos.map((ev) => {
                  const f = faixas.get(ev.id) ?? { faixa: 0, total: 1 };
                  const arrastavel = podeEditar && (ev.status === "pre_agendado" || ev.status === "confirmado");
                  const top = (ev.ini - inicioMin) * PX_POR_MIN;
                  const h = Math.max(ev.dur * PX_POR_MIN, ALTURA_MIN_EVENTO);
                  return (
                    <a
                      key={ev.id}
                      href={`/agenda/${ev.id}`}
                      draggable={arrastavel}
                      onDragStart={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        arrasto.current = { id: ev.id, offsetMin: (e.clientY - r.top) / PX_POR_MIN };
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", ev.id);
                      }}
                      onDragEnd={() => {
                        arrasto.current = null;
                        setAlvo(null);
                      }}
                      title={`${minutosParaHhmm(ev.ini)}–${minutosParaHhmm(ev.ini + ev.dur)} · ${ev.cliente} · ${ev.servico} · ${ev.profissional} · ${ROTULO_STATUS_AG[ev.status]}${ev.encaixe ? " · encaixe" : ""}`}
                      className={cn(
                        "absolute z-[5] overflow-hidden rounded-md border-l-4 px-1.5 py-0.5 text-[11px] leading-tight shadow-sm transition-shadow hover:z-30 hover:shadow-md",
                        COR_STATUS_AG[ev.status],
                        arrastavel && "cursor-grab active:cursor-grabbing",
                      )}
                      style={{
                        top,
                        height: h - 1,
                        left: `calc(${(f.faixa / f.total) * 100}% + 2px)`,
                        width: `calc(${100 / f.total}% - 4px)`,
                        borderLeftColor: ev.cor,
                      }}
                    >
                      <span className="block truncate font-semibold">
                        {minutosParaHhmm(ev.ini)} {ev.cliente}
                      </span>
                      {h > 36 && <span className="block truncate opacity-80">{ev.servico}</span>}
                      {h > 52 && agrupaPor !== "profissional" && <span className="block truncate opacity-70">{ev.profissional}</span>}
                    </a>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
