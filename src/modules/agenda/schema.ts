import { z } from "zod";
import { normalizarTelefone } from "@/lib/formatos/telefone";
import { ehDataValida, hhmmParaMinutos } from "./tempo";

export const STATUS_AGENDAMENTO = ["pre_agendado", "confirmado", "em_atendimento", "concluido", "faltou", "cancelado"] as const;
export type StatusAgendamento = (typeof STATUS_AGENDAMENTO)[number];

export const ROTULO_STATUS_AG: Record<StatusAgendamento, string> = {
  pre_agendado: "Pré-agendado",
  confirmado: "Confirmado",
  em_atendimento: "Em atendimento",
  concluido: "Concluído",
  faltou: "Faltou",
  cancelado: "Cancelado",
};

/** Classes Tailwind por status (bloco da agenda e selo). */
export const COR_STATUS_AG: Record<StatusAgendamento, string> = {
  pre_agendado: "border-amber-500 bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100",
  confirmado: "border-emerald-500 bg-emerald-100 text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-100",
  em_atendimento: "border-sky-500 bg-sky-100 text-sky-950 dark:bg-sky-950/60 dark:text-sky-100",
  concluido: "border-slate-400 bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
  faltou: "border-rose-500 bg-rose-100 text-rose-950 dark:bg-rose-950/60 dark:text-rose-100",
  cancelado: "border-slate-300 bg-slate-50 text-slate-400 line-through",
};

/** Ações permitidas a partir de cada status (espelha a máquina de estados do banco). */
export const PROXIMOS_STATUS: Record<StatusAgendamento, readonly StatusAgendamento[]> = {
  pre_agendado: ["confirmado", "cancelado", "faltou"],
  confirmado: ["em_atendimento", "faltou", "cancelado"],
  em_atendimento: ["concluido", "cancelado"],
  concluido: [],
  faltou: [],
  cancelado: [],
};

export const ROTULO_ACAO_STATUS: Record<StatusAgendamento, string> = {
  pre_agendado: "Voltar para pré-agendado",
  confirmado: "Confirmar",
  em_atendimento: "Iniciar atendimento",
  concluido: "Concluir",
  faltou: "Marcou falta",
  cancelado: "Cancelar agendamento",
};

const vazioParaNull = (v: string) => (v.trim() === "" ? null : v.trim());
const opcionalUuid = z
  .string()
  .transform(vazioParaNull)
  .pipe(z.uuid("Seleção inválida").nullable());

const data = z.string().refine(ehDataValida, "Data inválida");
const hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora inválida (use HH:MM)");

const telefoneOpcional = z
  .string()
  .transform(vazioParaNull)
  .refine((v) => v === null || normalizarTelefone(v) !== null, "Telefone inválido (use DDD + número)")
  .transform((v) => (v === null ? null : normalizarTelefone(v)));

export const agendamentoSchema = z
  .object({
    cliente_id: opcionalUuid,
    telefone: telefoneOpcional,
    servico_id: z.uuid("Escolha o serviço"),
    profissional_id: z.uuid("Escolha o profissional"),
    sala_id: opcionalUuid,
    data,
    hora,
    encaixe: z.boolean(),
    observacoes: z
      .string()
      .trim()
      .max(1000, "Máximo de 1000 caracteres")
      .transform((v) => (v === "" ? null : v)),
  })
  .refine((d) => d.cliente_id !== null || d.telefone !== null, { path: ["telefone"], message: "Informe o telefone do cliente" });

export const remarcacaoSchema = z.object({
  data,
  hora,
  profissional_id: opcionalUuid,
  sala_id: opcionalUuid,
  encaixe: z.boolean(),
});

export const mudancaStatusSchema = z.object({
  status: z.enum(STATUS_AGENDAMENTO),
  motivo: z
    .string()
    .trim()
    .max(300, "Máximo de 300 caracteres")
    .transform((v) => (v === "" ? null : v)),
});

export const TIPOS_BLOQUEIO = ["folga", "feriado", "bloqueio"] as const;
export const ROTULO_TIPO_BLOQUEIO: Record<(typeof TIPOS_BLOQUEIO)[number], string> = {
  folga: "Folga",
  feriado: "Feriado",
  bloqueio: "Bloqueio",
};

export const bloqueioSchema = z
  .object({
    tipo: z.enum(TIPOS_BLOQUEIO),
    profissional_id: opcionalUuid,
    sala_id: opcionalUuid,
    data_inicio: data,
    hora_inicio: z.string(),
    data_fim: data,
    hora_fim: z.string(),
    dia_inteiro: z.boolean(),
    motivo: z
      .string()
      .trim()
      .max(200, "Máximo de 200 caracteres")
      .transform((v) => (v === "" ? null : v)),
  })
  .superRefine((d, ctx) => {
    if (d.dia_inteiro) {
      if (d.data_fim < d.data_inicio) ctx.addIssue({ code: "custom", path: ["data_fim"], message: "A data final não pode ser antes da inicial" });
      return;
    }
    for (const [campo, valor] of [["hora_inicio", d.hora_inicio], ["hora_fim", d.hora_fim]] as const)
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(valor)) ctx.addIssue({ code: "custom", path: [campo], message: "Hora inválida" });
    if (d.data_fim < d.data_inicio || (d.data_fim === d.data_inicio && hhmmParaMinutos(d.hora_fim || "00:00") <= hhmmParaMinutos(d.hora_inicio || "00:00")))
      ctx.addIssue({ code: "custom", path: ["hora_fim"], message: "O fim deve ser depois do início" });
  });

export const esperaSchema = z
  .object({
    cliente_id: opcionalUuid,
    telefone: telefoneOpcional,
    servico_id: z.uuid("Escolha o serviço"),
    profissional_id: opcionalUuid,
    data_de: z.string().transform(vazioParaNull).pipe(data.nullable()),
    data_ate: z.string().transform(vazioParaNull).pipe(data.nullable()),
    periodo: z.enum(["manha", "tarde", "qualquer"]),
    observacao: z
      .string()
      .trim()
      .max(300)
      .transform((v) => (v === "" ? null : v)),
  })
  .refine((d) => d.cliente_id !== null || d.telefone !== null, { path: ["telefone"], message: "Informe o telefone do cliente" })
  .refine((d) => !d.data_de || !d.data_ate || d.data_ate >= d.data_de, { path: ["data_ate"], message: "A data final não pode ser antes da inicial" });

const inteiro = (min: number, max: number, msg: string) =>
  z.coerce.number({ error: msg }).int(msg).min(min, msg).max(max, msg);

export const configAgendaSchema = z.object({
  antecedencia_min_horas: inteiro(0, 720, "Entre 0 e 720 horas"),
  limite_remarcacoes: inteiro(0, 20, "Entre 0 e 20"),
  slot_min: inteiro(5, 120, "Entre 5 e 120 minutos"),
  janela_max_dias: inteiro(1, 365, "Entre 1 e 365 dias"),
  horas_expirar_sinal: inteiro(1, 168, "Entre 1 e 168 horas"),
});

/** Expediente: 7 dias × até 2 blocos (campos d{dia}_{bloco}_ini / _fim). */
export type BlocoHorario = { dia_semana: number; hora_inicio: string; hora_fim: string };

export function lerHorarios(fd: FormData): { blocos: BlocoHorario[]; erros: Record<string, string> } {
  const blocos: BlocoHorario[] = [];
  const erros: Record<string, string> = {};
  const rx = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (let dia = 0; dia < 7; dia++) {
    for (let b = 1; b <= 2; b++) {
      const ini = String(fd.get(`d${dia}_${b}_ini`) ?? "").trim();
      const fim = String(fd.get(`d${dia}_${b}_fim`) ?? "").trim();
      if (!ini && !fim) continue;
      const chave = `d${dia}_${b}`;
      if (!rx.test(ini) || !rx.test(fim)) erros[chave] = "Preencha início e fim (HH:MM)";
      else if (hhmmParaMinutos(fim) <= hhmmParaMinutos(ini)) erros[chave] = "O fim deve ser depois do início";
      else blocos.push({ dia_semana: dia, hora_inicio: ini, hora_fim: fim });
    }
    const dos = blocos.filter((x) => x.dia_semana === dia).sort((a, b) => a.hora_inicio.localeCompare(b.hora_inicio));
    if (dos.length === 2 && hhmmParaMinutos(dos[1].hora_inicio) < hhmmParaMinutos(dos[0].hora_fim)) erros[`d${dia}_1`] = "Os blocos do dia se sobrepõem";
  }
  return { blocos, erros };
}
