import { z } from "zod";
import { cpfValido, somenteDigitos } from "@/lib/formatos/cpf";
import { normalizarTelefone } from "@/lib/formatos/telefone";

const vazioParaNull = (v: string) => (v === "" ? null : v);

export const STATUS_CLIENTE = ["lead", "ativo", "inativo"] as const;
export const ROTULO_STATUS: Record<(typeof STATUS_CLIENTE)[number], string> = {
  lead: "Lead",
  ativo: "Ativo",
  inativo: "Inativo",
};

export const TIPOS_CONSENTIMENTO = ["tratamento_dados", "marketing", "whatsapp"] as const;
export const ROTULO_CONSENTIMENTO: Record<(typeof TIPOS_CONSENTIMENTO)[number], string> = {
  tratamento_dados: "Tratamento de dados (LGPD)",
  marketing: "Mensagens de marketing",
  whatsapp: "Contato por WhatsApp",
};
export const CANAIS_CONSENTIMENTO = ["painel", "presencial", "formulario", "whatsapp"] as const;

export const clienteSchema = z.object({
  nome: z.string().trim().min(2, "Informe o nome").max(160),
  telefone: z
    .string()
    .refine((v) => normalizarTelefone(v) !== null, "Telefone inválido (use DDD + número)")
    .transform((v) => normalizarTelefone(v)!),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => v === "" || z.email().safeParse(v).success, "E-mail inválido")
    .transform(vazioParaNull),
  cpf: z
    .string()
    .transform(somenteDigitos)
    .refine((v) => v === "" || cpfValido(v), "CPF inválido")
    .transform(vazioParaNull),
  data_nascimento: z
    .string()
    .trim()
    .transform(vazioParaNull)
    .pipe(z.iso.date("Data inválida").nullable())
    .refine((v) => v === null || (v >= "1900-01-01" && v <= new Date().toISOString().slice(0, 10)), "Data fora do intervalo permitido"),
  origem: z.string().trim().max(80).transform(vazioParaNull),
  status: z.enum(STATUS_CLIENTE, { error: "Status inválido" }),
  tags: z.array(z.uuid()),
});

export type ClienteEntrada = z.output<typeof clienteSchema>;

export function lerFormCliente(fd: FormData) {
  const s = (k: string) => String(fd.get(k) ?? "");
  return {
    nome: s("nome"),
    telefone: s("telefone"),
    email: s("email"),
    cpf: s("cpf"),
    data_nascimento: s("data_nascimento"),
    origem: s("origem"),
    status: s("status") || "lead",
    tags: fd.getAll("tags").map(String),
  };
}

export const consentimentoSchema = z.object({
  tipo: z.enum(TIPOS_CONSENTIMENTO),
  concedido: z.enum(["sim", "nao"]).transform((v) => v === "sim"),
  canal: z.enum(CANAIS_CONSENTIMENTO),
});

export const notaSchema = z.object({
  texto: z.string().trim().min(1, "Escreva a nota").max(4000, "Máximo de 4000 caracteres"),
});

/** Remove caracteres que têm significado na sintaxe de filtros do PostgREST (.or/ilike). */
export function sanitizarBusca(q: string): string {
  return q.replace(/[,()%*\\:"']/g, " ").trim().slice(0, 80);
}
