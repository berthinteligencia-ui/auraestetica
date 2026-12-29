import { z } from "zod";

export const TIPOS_CAMPANHA = ["aniversario", "retorno", "reativacao", "avulsa"] as const;
export const ROTULO_TIPO_CAMPANHA: Record<(typeof TIPOS_CAMPANHA)[number], string> = {
  aniversario: "Aniversariantes",
  retorno: "Retorno (sem voltar há um tempo)",
  reativacao: "Reativação de inativos",
  avulsa: "Avulsa",
};
export const ROTULO_STATUS_CAMPANHA: Record<string, string> = {
  rascunho: "Rascunho",
  enviando: "Enviando",
  concluida: "Concluída",
  cancelada: "Cancelada",
};

/** Rodapé obrigatório de toda mensagem de marketing (LGPD / boas práticas). */
export const RODAPE_OPTOUT = "Responda SAIR para não receber mais mensagens.";
export const VARIAVEIS_CAMPANHA = ["nome_cliente"] as const;

export const tagSchema = z.object({
  nome: z.string().trim().min(1, "Informe o nome").max(40, "No máximo 40 caracteres"),
  cor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, "Cor inválida").or(z.literal("")).transform((v) => v || null),
  categoria: z.enum(["", "origem", "interesse", "status", "financeiro"]).transform((v) => v || null),
});

export const campanhaSchema = z
  .object({
    nome: z.string().trim().min(1, "Informe o nome").max(120),
    tipo: z.enum(TIPOS_CAMPANHA, { error: "Tipo inválido" }),
    mensagem: z.string().trim().min(1, "Escreva a mensagem").max(800, "No máximo 800 caracteres"),
    status: z.enum(["", "lead", "ativo", "inativo"]).default(""),
    tag_ids: z.array(z.uuid()).max(20).default([]),
    dias_sem_visita: z.string().trim().default(""),
    aniversario: z.enum(["", "hoje", "mes"]).default(""),
    agendada_para: z.string().trim().default(""),
  })
  .superRefine((v, ctx) => {
    const desconhecidas = [...new Set([...v.mensagem.matchAll(/\{([a-z_]+)\}/gi)].map((m) => m[1].toLowerCase()))].filter((x) => !(VARIAVEIS_CAMPANHA as readonly string[]).includes(x));
    if (desconhecidas.length) ctx.addIssue({ code: "custom", path: ["mensagem"], message: `Variável não disponível em campanhas: ${desconhecidas.map((x) => `{${x}}`).join(", ")}` });
    if (v.dias_sem_visita !== "" && !/^\d{1,4}$/.test(v.dias_sem_visita)) ctx.addIssue({ code: "custom", path: ["dias_sem_visita"], message: "Informe um número de dias" });
    if (["retorno", "reativacao"].includes(v.tipo) && (v.dias_sem_visita === "" || Number(v.dias_sem_visita) < 1)) ctx.addIssue({ code: "custom", path: ["dias_sem_visita"], message: "Informe há quantos dias o cliente não volta" });
    if (v.tipo === "aniversario" && v.aniversario === "") ctx.addIssue({ code: "custom", path: ["aniversario"], message: "Escolha hoje ou o mês" });
    if (v.agendada_para !== "" && Number.isNaN(new Date(v.agendada_para).getTime())) ctx.addIssue({ code: "custom", path: ["agendada_para"], message: "Data inválida" });
  });

export type CampanhaEntrada = z.output<typeof campanhaSchema>;

/** Monta o `segmento` jsonb conforme o tipo (só os filtros que fazem sentido para ele). */
export function montarSegmento(v: CampanhaEntrada): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  if (v.status) s.status = v.status;
  if (v.tag_ids.length) s.tag_ids = v.tag_ids;
  if (v.tipo === "aniversario" && v.aniversario) s.aniversario = v.aniversario;
  if ((v.tipo === "retorno" || v.tipo === "reativacao") && v.dias_sem_visita) s.dias_sem_visita = Number(v.dias_sem_visita);
  return s;
}

/** Texto final enviado: variáveis resolvidas + rodapé de opt-out obrigatório. */
export function textoDaCampanha(mensagem: string, nomeCompleto: string): string {
  const nome = nomeCompleto.trim().split(/\s+/)[0] || "";
  const corpo = mensagem.replace(/\{\s*nome_cliente\s*\}/gi, nome).replace(/[ \t]+\n/g, "\n").trim();
  return `${corpo}\n\n${RODAPE_OPTOUT}`;
}
