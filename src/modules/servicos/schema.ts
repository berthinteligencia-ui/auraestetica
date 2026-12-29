import { z } from "zod";
import { reaisParaCentavos } from "@/lib/formatos/dinheiro";

const textoOpcional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Máximo de ${max} caracteres`)
    .transform((v) => (v === "" ? null : v));

/** Converte o sinal digitado: percentual (ex.: "12,5") ou valor em reais (ex.: "50,00") -> centavos. */
export function sinalDe(d: { sinal_tipo: "percentual" | "valor" | null; sinal_valor: string | null }) {
  const v = d.sinal_valor?.trim() ?? "";
  if (!d.sinal_tipo || v === "") return { sinal_percentual: null, sinal_centavos: null };
  if (d.sinal_tipo === "percentual") {
    const n = Number(v.replace(",", "."));
    return { sinal_percentual: Number.isFinite(n) ? Math.round(n * 100) / 100 : null, sinal_centavos: null };
  }
  return { sinal_percentual: null, sinal_centavos: reaisParaCentavos(v) };
}

export const servicoSchema = z
  .object({
    nome: z.string().trim().min(2, "Informe o nome do serviço").max(120, "Máximo de 120 caracteres"),
    descricao: textoOpcional(2000),
    duracao_min: z.coerce.number({ error: "Informe a duração" }).int("Use minutos inteiros").min(5, "Mínimo de 5 minutos").max(720, "Máximo de 12 horas"),
    intervalo_apos_min: z.coerce.number().int().min(0, "Não pode ser negativo").max(240, "Máximo de 4 horas"),
    preco: z.string().transform((v, ctx) => {
      const c = reaisParaCentavos(v);
      if (c === null) ctx.addIssue({ code: "custom", message: "Preço inválido (ex.: 150,00)" });
      return c ?? 0;
    }),
    exige_sinal: z.boolean(),
    sinal_tipo: z.enum(["percentual", "valor"]).nullable(),
    sinal_valor: z.string().trim().nullable(),
    orientacoes_preparo: textoOpcional(4000),
    ativo: z.boolean(),
    profissionais: z.array(z.uuid()),
  })
  .superRefine((d, ctx) => {
    if (!d.exige_sinal) return;
    if (!d.sinal_tipo) {
      ctx.addIssue({ code: "custom", path: ["sinal_tipo"], message: "Escolha o tipo de sinal" });
      return;
    }
    const { sinal_percentual, sinal_centavos } = sinalDe(d);
    if (d.sinal_tipo === "percentual") {
      if (sinal_percentual === null || !(sinal_percentual > 0))
        ctx.addIssue({ code: "custom", path: ["sinal_valor"], message: "Informe o percentual do sinal" });
      else if (sinal_percentual > 100)
        ctx.addIssue({ code: "custom", path: ["sinal_valor"], message: "O percentual máximo é 100" });
    } else if (sinal_centavos === null || sinal_centavos <= 0) {
      ctx.addIssue({ code: "custom", path: ["sinal_valor"], message: "Informe o valor do sinal (ex.: 50,00)" });
    } else if (sinal_centavos > d.preco) {
      ctx.addIssue({ code: "custom", path: ["sinal_valor"], message: "O sinal não pode ser maior que o preço" });
    }
  });

export type ServicoEntrada = z.output<typeof servicoSchema>;

/** Lê o FormData bruto no formato esperado pelo schema. */
export function lerFormServico(fd: FormData) {
  const s = (k: string) => String(fd.get(k) ?? "");
  return {
    nome: s("nome"),
    descricao: s("descricao"),
    duracao_min: s("duracao_min"),
    intervalo_apos_min: s("intervalo_apos_min") || "0",
    preco: s("preco"),
    exige_sinal: fd.get("exige_sinal") === "on",
    sinal_tipo: s("sinal_tipo") === "" ? null : s("sinal_tipo"),
    sinal_valor: s("sinal_valor") === "" ? null : s("sinal_valor"),
    orientacoes_preparo: s("orientacoes_preparo"),
    ativo: fd.get("ativo") === "on",
    profissionais: fd.getAll("profissionais").map(String),
  };
}
