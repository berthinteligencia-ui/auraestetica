import type { ZodError } from "zod";

/** Estado devolvido pelas Server Actions de formulário (useActionState). */
export type EstadoAcao = {
  ok?: boolean;
  erro?: string;
  mensagem?: string;
  /** Erros por campo, chave = nome do input */
  erros?: Record<string, string>;
  /** Valores digitados, para repovoar o formulário após erro */
  valores?: Record<string, string>;
};

export function errosDoZod(error: ZodError): Record<string, string> {
  const erros: Record<string, string> = {};
  for (const issue of error.issues) {
    const chave = issue.path.join(".") || "_";
    if (!(chave in erros)) erros[chave] = issue.message;
  }
  return erros;
}

export function valoresDoForm(formData: FormData): Record<string, string> {
  const v: Record<string, string> = {};
  for (const [k, val] of formData.entries()) {
    if (typeof val !== "string" || k.startsWith("$ACTION")) continue;
    v[k] = val;
    // campos repetidos (checkboxes múltiplos): lista separada por vírgula em "_<nome>"
    v[`_${k}`] = formData.getAll(k).filter((x) => typeof x === "string").join(",");
  }
  return v;
}

/** Converte erros do Postgres/PostgREST em mensagens amigáveis em português. */
export function mensagemErroBanco(error: { code?: string; message: string; details?: string } | null): string {
  if (!error) return "Erro desconhecido.";
  // Erros de regra de negócio levantados pelas funções do banco (mensagens já em português)
  if (error.code === "P0001") return error.message;
  switch (error.code) {
    case "23505":
      return /telefone/.test(error.message + (error.details ?? ""))
        ? "Já existe um cliente com este telefone."
        : /cpf/.test(error.message + (error.details ?? ""))
          ? "Já existe um cliente com este CPF."
          : "Já existe um registro com estes dados.";
    case "23503":
      return "Registro relacionado não encontrado ou ainda em uso.";
    case "23514":
      return "Algum valor informado não é permitido.";
    case "42501":
      return "Você não tem permissão para esta ação.";
    default:
      if (/administrador ativo/i.test(error.message)) return "A clínica precisa ter pelo menos um administrador ativo.";
      return "Não foi possível salvar. Tente novamente.";
  }
}
