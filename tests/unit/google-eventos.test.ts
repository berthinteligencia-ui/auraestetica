import { describe, expect, it } from "vitest";
import { decidirEntrada, eventoIdDoAgendamento, extrairContatos, montarEventoGoogle, normalizarEvento, type EventoGoogle } from "@/modules/google/eventos";

const TZ = "America/Sao_Paulo";
const AGORA = new Date("2026-12-11T15:00:00Z");
const AG_ID = "0b6f3f0e-7d3a-4c1e-9a55-1f2f6a7a9c10";
const ev = (extra: Partial<EventoGoogle> = {}): EventoGoogle => ({
  id: "abc",
  etag: '"e1"',
  status: "confirmed",
  summary: "Reunião",
  start: { dateTime: "2026-12-14T10:00:00-03:00" },
  end: { dateTime: "2026-12-14T11:00:00-03:00" },
  ...extra,
});
const ag = (extra = {}) => ({ id: AG_ID, status: "confirmado", inicio: "2026-12-14T13:00:00Z", fim: "2026-12-14T14:00:00Z", ...extra });

describe("extrairContatos", () => {
  it("acha telefones BR em vários formatos e devolve as variações com/sem o 9º dígito", () => {
    for (const t of ["Maria (11) 99999-0001 limpeza", "tel 11999990001", "+55 11 99999-0001", "5511999990001"]) {
      const c = extrairContatos(t);
      expect(c.telefones, t).toEqual(expect.arrayContaining(["+5511999990001", "+551199990001"]));
    }
    // número antigo, sem o 9
    expect(extrairContatos("ligar 11 9999-0001").telefones).toEqual(expect.arrayContaining(["+5511999990001", "+551199990001"]));
  });
  it("não confunde datas, horários nem números curtos com telefone", () => {
    expect(extrairContatos("Consulta 2026-12-14 às 10:00, sala 12, protocolo 123456").telefones).toEqual([]);
    expect(extrairContatos("14/12/2026 10:00").telefones).toEqual([]);
    expect(extrairContatos("00000000000").telefones).toEqual([]);
  });
  it("junta e-mails do texto e dos convidados (minúsculos, sem duplicar)", () => {
    const c = extrairContatos("Falar com Ana@Exemplo.com", ["ana@exemplo.com", "Bia@x.com"]);
    expect(c.emails.sort()).toEqual(["ana@exemplo.com", "bia@x.com"]);
  });
});

describe("normalizarEvento", () => {
  it("reconhece evento criado pelo sistema só com a marca E um uuid válido", () => {
    expect(normalizarEvento(ev({ extendedProperties: { private: { origem: "clinica", agendamento_id: AG_ID } } }), TZ).agendamentoId).toBe(AG_ID);
    expect(normalizarEvento(ev({ extendedProperties: { private: { agendamento_id: AG_ID } } }), TZ).agendamentoId).toBeNull();
    expect(normalizarEvento(ev({ extendedProperties: { private: { origem: "clinica", agendamento_id: "'; drop table" } } }), TZ).agendamentoId).toBeNull();
  });
  it("dia inteiro vira meia-noite local → meia-noite local seguinte", () => {
    const n = normalizarEvento(ev({ start: { date: "2026-12-14" }, end: { date: "2026-12-15" } }), TZ);
    expect(n.inicio?.toISOString()).toBe("2026-12-14T03:00:00.000Z");
    expect(n.fim?.toISOString()).toBe("2026-12-15T03:00:00.000Z");
  });
  it("marca recorrente, livre e cancelado; ignora convidados que são salas/grupos e o próprio dono", () => {
    expect(normalizarEvento(ev({ recurrence: ["RRULE:FREQ=DAILY"] }), TZ).recorrente).toBe(true);
    expect(normalizarEvento(ev({ recurringEventId: "x" }), TZ).recorrente).toBe(true);
    expect(normalizarEvento(ev({ transparency: "transparent" }), TZ).livre).toBe(true);
    expect(normalizarEvento(ev({ status: "cancelled" }), TZ).cancelado).toBe(true);
    const n = normalizarEvento(ev({ attendees: [{ email: "dono@x.com", self: true }, { email: "sala@resource.calendar.google.com", resource: true }, { email: "Cli@x.com" }] }), TZ);
    expect(n.emails).toEqual(["cli@x.com"]);
  });
  it("data inválida vira null (nunca explode)", () => {
    const n = normalizarEvento(ev({ start: { dateTime: "lixo" }, end: {} }), TZ);
    expect(n.inicio).toBeNull();
    expect(n.fim).toBeNull();
  });
});

describe("montarEventoGoogle", () => {
  it("id determinístico em base32hex; só primeiro nome; sem dados pessoais; marca de origem", () => {
    const e = montarEventoGoogle({ id: AG_ID, status: "confirmado", inicio: "2026-12-14T13:00:00Z", fim: "2026-12-14T13:30:00Z", servico: "Limpeza", cliente_primeiro_nome: "Maria", profissional: "Dra. A", sala: "Sala 1", fuso: TZ });
    expect(e.id).toBe(eventoIdDoAgendamento(AG_ID));
    expect(e.id).toMatch(/^[a-v0-9]{32}$/);
    expect(e.summary).toBe("Limpeza — Maria");
    expect(e.extendedProperties.private).toEqual({ origem: "clinica", agendamento_id: AG_ID });
    expect(e.start).toEqual({ dateTime: "2026-12-14T13:00:00.000Z", timeZone: TZ });
    expect(JSON.stringify(e)).not.toMatch(/@|\+55|observa/i);
  });
});

describe("decidirEntrada", () => {
  const n = (extra: Partial<EventoGoogle> = {}) => normalizarEvento(ev(extra), TZ);

  it("evento nosso, idêntico → ignora (eco do que acabamos de enviar: sem laço)", () => {
    expect(decidirEntrada(n(), ag(), AGORA)).toEqual({ tipo: "ignorar", motivo: "igual" });
  });
  it("evento nosso com início diferente → remarcar", () => {
    const r = decidirEntrada(n({ start: { dateTime: "2026-12-15T10:00:00-03:00" }, end: { dateTime: "2026-12-15T11:00:00-03:00" } }), ag(), AGORA);
    expect(r).toMatchObject({ tipo: "remarcar" });
  });
  it("só a duração mudou no Google → ignora (serviço manda na duração)", () => {
    expect(decidirEntrada(n({ end: { dateTime: "2026-12-14T11:30:00-03:00" } }), ag(), AGORA)).toEqual({ tipo: "ignorar", motivo: "duracao_alterada" });
  });
  it("evento nosso apagado no Google → pendência (NUNCA cancela sozinho)", () => {
    expect(decidirEntrada(n({ status: "cancelled" }), ag(), AGORA)).toEqual({ tipo: "pendencia_excluido" });
  });
  it("agendamento já concluído/cancelado/faltou não é mexido pelo Google", () => {
    for (const status of ["concluido", "cancelado", "faltou", "em_atendimento"])
      expect(decidirEntrada(n({ status: "cancelled" }), ag({ status }), AGORA)).toEqual({ tipo: "ignorar", motivo: "status_final" });
  });
  it("evento de fora: bloqueia o horário; cancelado/livre libera; recorrente e passado são ignorados", () => {
    expect(decidirEntrada(n(), null, AGORA)).toMatchObject({ tipo: "bloquear" });
    expect(decidirEntrada(n({ status: "cancelled" }), null, AGORA)).toEqual({ tipo: "remover_bloqueio" });
    expect(decidirEntrada(n({ transparency: "transparent" }), null, AGORA)).toEqual({ tipo: "remover_bloqueio" });
    expect(decidirEntrada(n({ recurrence: ["RRULE:FREQ=WEEKLY"] }), null, AGORA)).toEqual({ tipo: "ignorar", motivo: "recorrente" });
    expect(decidirEntrada(n({ start: { dateTime: "2026-01-01T10:00:00-03:00" }, end: { dateTime: "2026-01-01T11:00:00-03:00" } }), null, AGORA)).toEqual({ tipo: "ignorar", motivo: "passado" });
    expect(decidirEntrada(n({ start: { dateTime: "x" } }), null, AGORA)).toEqual({ tipo: "ignorar", motivo: "sem_horario" });
  });
});
