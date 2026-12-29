import { normalizarTelefone } from "@/lib/formatos/telefone";
import { localParaDate } from "@/modules/agenda/tempo";
import { variantesTelefoneBR } from "@/modules/lembretes/utils";

/** Pedaço do recurso "Event" da Google Calendar API que o sistema usa. */
export type EventoGoogle = {
  id: string;
  etag?: string;
  status?: "confirmed" | "tentative" | "cancelled";
  summary?: string;
  description?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  attendees?: { email?: string; self?: boolean; resource?: boolean }[];
  recurrence?: string[];
  recurringEventId?: string;
  transparency?: "opaque" | "transparent";
  extendedProperties?: { private?: Record<string, string> };
};

export type EventoNormalizado = {
  id: string;
  etag: string | null;
  cancelado: boolean;
  recorrente: boolean;
  livre: boolean;
  inicio: Date | null;
  fim: Date | null;
  resumo: string;
  texto: string;
  emails: string[];
  /** id do agendamento, quando o evento foi criado por este sistema */
  agendamentoId: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function instante(p: EventoGoogle["start"], tz: string): Date | null {
  if (!p) return null;
  if (p.dateTime) {
    const d = new Date(p.dateTime);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (p.date && /^\d{4}-\d{2}-\d{2}$/.test(p.date)) return localParaDate(p.date, "00:00", tz);
  return null;
}

export function normalizarEvento(ev: EventoGoogle, tz: string): EventoNormalizado {
  const privada = ev.extendedProperties?.private ?? {};
  const emails = (ev.attendees ?? [])
    .filter((a) => a.email && !a.self && !a.resource && !/@(group\.)?(resource\.)?calendar\.google\.com$/i.test(a.email))
    .map((a) => a.email!.toLowerCase());
  return {
    id: ev.id,
    etag: ev.etag ?? null,
    cancelado: ev.status === "cancelled",
    recorrente: Boolean(ev.recurrence?.length || ev.recurringEventId),
    livre: ev.transparency === "transparent",
    inicio: instante(ev.start, tz),
    // evento de dia inteiro: o "end.date" já é exclusivo (dia seguinte)
    fim: instante(ev.end, tz),
    resumo: (ev.summary ?? "").trim(),
    texto: `${ev.summary ?? ""}\n${ev.description ?? ""}`,
    emails,
    agendamentoId: privada.origem === "clinica" && UUID.test(privada.agendamento_id ?? "") ? privada.agendamento_id : null,
  };
}

/**
 * Procura telefone (BR) e e-mail no título/descrição/convidados. O telefone volta em todas as
 * variações com/sem o 9º dígito (o cadastro pode ter qualquer uma). Números inválidos são descartados.
 */
export function extrairContatos(texto: string, emailsConvidados: string[] = []): { telefones: string[]; emails: string[] } {
  const telefones = new Set<string>();
  for (const m of texto.matchAll(/\+?\d[\d\s().-]{8,18}\d/g)) {
    const digitos = m[0].replace(/\D/g, "");
    if (digitos.length < 10 || digitos.length > 13) continue;
    const e164 = normalizarTelefone(m[0].trim().startsWith("+") ? `+${digitos}` : digitos);
    if (!e164 || !e164.startsWith("+55")) continue;
    for (const v of variantesTelefoneBR(e164.slice(1))) telefones.add(v);
  }
  const emails = new Set<string>(emailsConvidados.map((e) => e.toLowerCase()));
  for (const m of texto.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) emails.add(m[0].toLowerCase());
  return { telefones: [...telefones], emails: [...emails] };
}

/** O id do evento é o do agendamento sem hífens (hex ⊂ alfabeto base32hex do Google): envio idempotente. */
export const eventoIdDoAgendamento = (agendamentoId: string) => agendamentoId.replace(/-/g, "").toLowerCase();

export type DadosAgendamento = {
  id: string;
  status: string;
  inicio: string;
  fim: string;
  servico: string;
  cliente_primeiro_nome: string;
  profissional: string;
  sala: string | null;
  fuso: string;
};

/** Corpo do evento. LGPD: só o primeiro nome do cliente; nada de telefone, e-mail ou observações. */
export function montarEventoGoogle(d: DadosAgendamento) {
  const linhas = [`Profissional: ${d.profissional}`, d.sala ? `Sala: ${d.sala}` : null, "", "Criado pelo sistema da clínica. Para remarcar, edite aqui ou no sistema."];
  return {
    id: eventoIdDoAgendamento(d.id),
    status: "confirmed" as const,
    summary: `${d.servico} — ${d.cliente_primeiro_nome}`.slice(0, 200),
    description: linhas.filter((l) => l !== null).join("\n"),
    location: d.sala ?? undefined,
    start: { dateTime: new Date(d.inicio).toISOString(), timeZone: d.fuso },
    end: { dateTime: new Date(d.fim).toISOString(), timeZone: d.fuso },
    extendedProperties: { private: { origem: "clinica", agendamento_id: d.id } },
  };
}

export type AgendamentoAtual = { id: string; status: string; inicio: string; fim: string } | null;

export type AcaoEntrada =
  | { tipo: "ignorar"; motivo: "recorrente" | "sem_horario" | "passado" | "igual" | "status_final" | "duracao_alterada" }
  | { tipo: "remarcar"; inicio: Date }
  | { tipo: "pendencia_excluido" }
  | { tipo: "remover_bloqueio" }
  | { tipo: "bloquear"; inicio: Date; fim: Date };

/**
 * Decide o que fazer com um evento vindo do Google (função pura, testável).
 * Regra de ouro: alterações vindas de fora nunca cancelam consulta sozinhas — viram pendência.
 */
export function decidirEntrada(ev: EventoNormalizado, ag: AgendamentoAtual, agora: Date = new Date()): AcaoEntrada {
  if (ag) {
    if (!["pre_agendado", "confirmado"].includes(ag.status)) return { tipo: "ignorar", motivo: "status_final" };
    if (ev.cancelado) return { tipo: "pendencia_excluido" };
    if (!ev.inicio || !ev.fim) return { tipo: "ignorar", motivo: "sem_horario" };
    const mesmoInicio = ev.inicio.getTime() === new Date(ag.inicio).getTime();
    const mesmoFim = ev.fim.getTime() === new Date(ag.fim).getTime();
    if (mesmoInicio && mesmoFim) return { tipo: "ignorar", motivo: "igual" };
    // só o início move a consulta; mudar a duração no Google não altera o serviço
    if (ev.fim.getTime() - ev.inicio.getTime() !== new Date(ag.fim).getTime() - new Date(ag.inicio).getTime() && mesmoInicio) return { tipo: "ignorar", motivo: "duracao_alterada" };
    return { tipo: "remarcar", inicio: ev.inicio };
  }
  if (ev.cancelado || ev.livre) return { tipo: "remover_bloqueio" };
  if (ev.recorrente) return { tipo: "ignorar", motivo: "recorrente" };
  if (!ev.inicio || !ev.fim || ev.fim <= ev.inicio) return { tipo: "ignorar", motivo: "sem_horario" };
  if (ev.fim.getTime() < somarMs(agora, -24 * 3600_000).getTime()) return { tipo: "ignorar", motivo: "passado" };
  return { tipo: "bloquear", inicio: ev.inicio, fim: ev.fim };
}

const somarMs = (d: Date, ms: number) => new Date(d.getTime() + ms);
