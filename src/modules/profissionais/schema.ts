import { z } from "zod";

const vazioParaNull = (v: string) => (v === "" ? null : v);

export const profissionalSchema = z.object({
  nome: z.string().trim().min(2, "Informe o nome").max(120),
  especialidade: z.string().trim().max(120).transform(vazioParaNull),
  registro_conselho: z.string().trim().max(40).transform(vazioParaNull),
  cor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Cor inválida"),
  comissao_percentual: z
    .string()
    .trim()
    .transform((v) => Number(v.replace(",", ".") || "0"))
    .pipe(z.number({ error: "Comissão inválida" }).min(0, "Mínimo 0").max(100, "Máximo 100")),
  usuario_id: z.string().transform(vazioParaNull).pipe(z.uuid("Usuário inválido").nullable()),
  ativo: z.boolean(),
});
