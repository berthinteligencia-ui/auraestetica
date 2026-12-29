/**
 * Utilitários de data/hora no fuso da CLÍNICA (nunca no do navegador/servidor).
 * "Data local" = YYYY-MM-DD e "hora local" = HH:MM, ambas no fuso da clínica.
 */

export type PartesLocais = { data: string; hhmm: string; dow: number; minutos: number };

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatador(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function partes(d: Date, tz: string) {
  const o: Record<string, number> = {};
  for (const p of formatador(tz).formatToParts(d)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Minutos a leste do UTC no instante `d` (ex.: Brasília = -180). */
function offsetMin(d: Date, tz: string): number {
  const p = partes(d, tz);
  const comoUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((comoUtc - Math.floor(d.getTime() / 1000) * 1000) / 60000);
}

/** Converte data+hora locais da clínica em um instante (Date). */
export function localParaDate(data: string, hhmm: string, tz: string): Date {
  const [y, m, d] = data.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const palpite = Date.UTC(y, m - 1, d, h, mi);
  const off1 = offsetMin(new Date(palpite), tz);
  let ts = palpite - off1 * 60000;
  const off2 = offsetMin(new Date(ts), tz); // corrige a virada de horário de verão
  if (off2 !== off1) ts = palpite - off2 * 60000;
  return new Date(ts);
}

export function partesLocais(instante: Date | string, tz: string): PartesLocais {
  const d = typeof instante === "string" ? new Date(instante) : instante;
  const p = partes(d, tz);
  const pad = (n: number) => String(n).padStart(2, "0");
  const data = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  return {
    data,
    hhmm: `${pad(p.hour)}:${pad(p.minute)}`,
    dow: new Date(`${data}T12:00:00Z`).getUTCDay(),
    minutos: p.hour * 60 + p.minute,
  };
}

export function hojeLocal(tz: string, agora: Date = new Date()): string {
  return partesLocais(agora, tz).data;
}

export function ehDataValida(valor: string | undefined | null): valor is string {
  if (!valor || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const d = new Date(`${valor}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valor;
}

export function somarDias(data: string, n: number): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Segunda-feira da semana da data. */
export function inicioDaSemana(data: string): string {
  const dow = new Date(`${data}T12:00:00Z`).getUTCDay();
  return somarDias(data, -((dow + 6) % 7));
}

export function somarMeses(data: string, n: number): string {
  const [y, m] = data.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}-01`;
}

/** Os dias exibidos no calendário do mês (semanas completas, segunda a domingo). */
export function diasDoCalendarioMes(data: string): string[] {
  const primeiro = `${data.slice(0, 7)}-01`;
  const ultimo = somarDias(somarMeses(primeiro, 1), -1);
  const ini = inicioDaSemana(primeiro);
  const fim = somarDias(inicioDaSemana(ultimo), 6);
  const dias: string[] = [];
  for (let d = ini; d <= fim; d = somarDias(d, 1)) dias.push(d);
  return dias;
}

export const NOMES_DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;
export const NOMES_DIAS_LONGOS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"] as const;
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

export function rotuloDia(data: string): string {
  const dow = new Date(`${data}T12:00:00Z`).getUTCDay();
  const [, m, d] = data.split("-");
  return `${NOMES_DIAS[dow]}, ${d}/${m}`;
}

export function rotuloMes(data: string): string {
  const [y, m] = data.split("-").map(Number);
  return `${MESES[m - 1]} de ${y}`;
}

export function hhmmParaMinutos(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function minutosParaHhmm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}
