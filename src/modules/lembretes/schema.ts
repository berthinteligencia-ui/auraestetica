import { z } from "zod";
import { variaveisDesconhecidas } from "./utils";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use o formato HH:MM");

export const configLembretesSchema = z.object({
  ativo: z.boolean(),
  silencioso_inicio: hhmm,
  silencioso_fim: hhmm,
  pesquisa_dias: z.number().int().min(0, "Entre 0 e 90 dias").max(90, "Entre 0 e 90 dias").nullable(),
});

export const UNIDADES = { minutos: 1, horas: 60, dias: 1440 } as const;

export const regraSchema = z
  .object({
    servico_id: z.union([z.uuid(), z.literal("")]),
    valor: z.coerce.number({ error: "Informe um número" }).int("Use um número inteiro").min(1, "Mínimo 1"),
    unidade: z.enum(["minutos", "horas", "dias"]),
  })
  .transform((v, ctx) => {
    const minutos = v.valor * UNIDADES[v.unidade];
    if (minutos < 5 || minutos > 10080) {
      ctx.addIssue({ code: "custom", path: ["valor"], message: "A antecedência deve ficar entre 5 minutos e 7 dias" });
      return z.NEVER;
    }
    return { servico_id: v.servico_id || null, antecedencia_min: minutos };
  });

export const modeloSchema = z.object({
  corpo: z.string().trim().min(1, "Escreva a mensagem").max(1000, "No máximo 1000 caracteres"),
}).superRefine((v, ctx) => {
  const desconhecidas = variaveisDesconhecidas(v.corpo);
  if (desconhecidas.length) ctx.addIssue({ code: "custom", path: ["corpo"], message: `Variável desconhecida: ${desconhecidas.map((x) => `{${x}}`).join(", ")}` });
});

export function rotuloAntecedencia(min: number): string {
  if (min % 1440 === 0) return `${min / 1440} ${min / 1440 === 1 ? "dia" : "dias"} antes`;
  if (min % 60 === 0) return `${min / 60} h antes`;
  return `${min} min antes`;
}
