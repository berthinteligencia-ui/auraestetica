"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, CalendarDays } from "lucide-react";
import { cn } from "@/lib/utils";
import { ROTULO_STATUS_AG, type StatusAgendamento } from "@/modules/agenda/schema";

export type ItemAgendaHoje = {
  id: string;
  hora: string;
  status: StatusAgendamento;
  clienteNome: string;
  servicoNome: string;
  profissionalNome: string;
  salaId: string | null;
  salaNome: string | null;
};

export type SalaFiltro = {
  id: string;
  nome: string;
};

const ESTILO_STATUS: Record<StatusAgendamento, string> = {
  pre_agendado: "bg-warning-container text-on-warning-container",
  confirmado: "bg-success-container text-on-success-container",
  em_atendimento: "bg-surface-variant text-primary",
  concluido: "bg-surface-low text-muted-foreground",
  faltou: "bg-destructive/10 text-destructive",
  cancelado: "bg-surface-low text-muted-foreground line-through",
};

function iniciais(nome: string) {
  return nome
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

export function AgendaHoje({
  itens,
  salas,
  podeAgendar,
}: {
  itens: ItemAgendaHoje[];
  salas: SalaFiltro[];
  podeAgendar: boolean;
}) {
  const [salaSelecionada, setSalaSelecionada] = useState<string>("todas");

  const filtrados =
    salaSelecionada === "todas"
      ? itens
      : salaSelecionada === "sem-sala"
        ? itens.filter((i) => i.salaId === null)
        : itens.filter((i) => i.salaId === salaSelecionada);

  const temSemSala = itens.some((i) => i.salaId === null);

  return (
    <article className="flex flex-col gap-5 rounded-2xl bg-card p-6 ring-1 ring-border/80">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h2 className="font-heading text-xl font-semibold tracking-tight text-foreground">Agenda de procedimentos</h2>
          <p className="text-xs text-muted-foreground">Atendimentos de hoje organizados por horário e sala</p>
        </div>

        {salas.length > 0 && (
          <div
            role="tablist"
            aria-label="Filtrar por sala"
            className="inline-flex flex-wrap items-center gap-1 rounded-full bg-surface-low p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={salaSelecionada === "todas"}
              onClick={() => setSalaSelecionada("todas")}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 ease-out",
                salaSelecionada === "todas"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
              )}
            >
              Todas
            </button>
            {salas.map((sala) => (
              <button
                key={sala.id}
                type="button"
                role="tab"
                aria-selected={salaSelecionada === sala.id}
                onClick={() => setSalaSelecionada(sala.id)}
                className={cn(
                  "rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 ease-out",
                  salaSelecionada === sala.id
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                )}
              >
                {sala.nome}
              </button>
            ))}
            {temSemSala && (
              <button
                type="button"
                role="tab"
                aria-selected={salaSelecionada === "sem-sala"}
                onClick={() => setSalaSelecionada("sem-sala")}
                className={cn(
                  "rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 ease-out",
                  salaSelecionada === "sem-sala"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                )}
              >
                Sem sala
              </button>
            )}
          </div>
        )}
      </header>

      {filtrados.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-input bg-surface-low/60 px-6 py-10 text-center">
          <CalendarDays className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">
            {itens.length === 0 ? "Nenhum atendimento agendado para hoje." : "Nenhum atendimento nesta sala hoje."}
          </p>
          {podeAgendar && (
            <Link href="/agenda/novo" className="text-xs font-medium text-primary underline-offset-4 hover:underline">
              Criar novo agendamento
            </Link>
          )}
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {filtrados.map((item) => (
            <li key={item.id} className="py-3.5 first:pt-1 last:pb-1">
              <Link
                href={`/agenda/${item.id}`}
                className="group flex flex-col justify-between gap-3 rounded-xl p-2 -mx-2 transition-colors hover:bg-surface-low sm:flex-row sm:items-center"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="shrink-0 rounded-lg bg-surface-low px-2.5 py-1 font-mono text-xs font-medium text-foreground tabular-nums group-hover:bg-card">
                    {item.hora}
                  </span>
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-variant text-xs font-semibold text-primary">
                    {iniciais(item.clienteNome) || "CL"}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-foreground">{item.clienteNome}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[item.servicoNome, item.profissionalNome, item.salaNome].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                </div>

                <span
                  className={cn(
                    "self-end sm:self-center shrink-0 rounded-full px-3 py-1 text-xs font-medium",
                    ESTILO_STATUS[item.status],
                  )}
                >
                  {ROTULO_STATUS_AG[item.status]}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <footer className="flex items-center justify-between border-t border-border pt-3 text-xs">
        <span className="text-muted-foreground">
          {filtrados.length} {filtrados.length === 1 ? "atendimento exibido" : "atendimentos exibidos"}
        </span>
        <Link
          href="/agenda"
          className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
        >
          Ver agenda completa
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Link>
      </footer>
    </article>
  );
}
