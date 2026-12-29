/** Funções puras dos lembretes (sem I/O): modelo de mensagem, respostas e telefones. */

export const VARIAVEIS = [
  "nome_cliente",
  "servico",
  "profissional",
  "data",
  "hora",
  "endereco",
  "orientacoes_preparo",
  "link_pagamento",
] as const;
export type Variavel = (typeof VARIAVEIS)[number];

export const DESCRICAO_VARIAVEL: Record<Variavel, string> = {
  nome_cliente: "Nome do cliente",
  servico: "Serviço agendado",
  profissional: "Profissional",
  data: "Data da consulta (ex.: sexta-feira, 12/12)",
  hora: "Horário (ex.: 14:30)",
  endereco: "Endereço da clínica",
  orientacoes_preparo: "Orientações de preparo do serviço",
  link_pagamento: "Link de pagamento (disponível após o módulo financeiro; por ora fica vazio)",
};

export const MODELO_PADRAO = {
  lembrete:
    "Olá, {nome_cliente}! Lembrete da sua consulta:\n*{servico}* com {profissional}\n📅 {data} às {hora}\n📍 {endereco}\n{orientacoes_preparo}\n\nResponda *1* para confirmar, *2* para remarcar ou *3* para cancelar.",
  pesquisa: "Olá, {nome_cliente}! Como foi o seu atendimento de {servico}? Responda com uma nota de 0 a 10. Obrigado!",
} as const;

/**
 * Troca {variavel} pelos valores. Variáveis desconhecidas ficam como estão (o admin vê o erro
 * na prévia); variáveis sem valor somem, e linhas em branco em excesso são enxugadas.
 */
export function renderizarModelo(corpo: string, valores: Partial<Record<Variavel, string | null | undefined>>): string {
  return corpo
    .replace(/\{([a-z_]+)\}/g, (inteiro, nome: string) =>
      (VARIAVEIS as readonly string[]).includes(nome) ? (valores[nome as Variavel] ?? "").trim() : inteiro,
    )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Variáveis usadas no texto que não existem (para avisar no editor). */
export function variaveisDesconhecidas(corpo: string): string[] {
  return [...new Set([...corpo.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]))].filter((v) => !(VARIAVEIS as readonly string[]).includes(v));
}

type Endereco = { logradouro?: string; numero?: string; bairro?: string; cidade?: string; uf?: string; complemento?: string };

export function formatarEndereco(e: unknown): string {
  const x = (e && typeof e === "object" ? e : {}) as Endereco;
  const rua = [x.logradouro, x.numero].filter(Boolean).join(", ");
  const cidade = [x.cidade, x.uf].filter(Boolean).join("/");
  return [rua, x.complemento, x.bairro, cidade].filter(Boolean).join(" - ");
}

export function formatarDataHora(iso: string, fuso: string): { data: string; hora: string } {
  const d = new Date(iso);
  return {
    data: new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: fuso }).format(d),
    hora: new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: fuso }).format(d),
  };
}

// ---------------------------------------------------------------------
// Respostas do cliente
// ---------------------------------------------------------------------
export type AcaoResposta = "confirmar" | "remarcar" | "cancelar" | "sair";
export type RespostaInterpretada = { acao?: AcaoResposta; nota?: number };

const normalizar = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const PALAVRAS: Record<string, AcaoResposta> = {
  "1": "confirmar",
  sim: "confirmar",
  confirmo: "confirmar",
  confirmar: "confirmar",
  confirmado: "confirmar",
  "2": "remarcar",
  remarcar: "remarcar",
  remarco: "remarcar",
  "3": "cancelar",
  cancelar: "cancelar",
  cancelo: "cancelar",
  sair: "sair",
  parar: "sair",
  stop: "sair",
};

/**
 * Só aceita respostas curtas e inequívocas: a resposta pode cancelar uma consulta, então frases
 * livres ("não sei se posso ir") NÃO são interpretadas. "1/2/3" valem também como nota (0–10) da
 * pesquisa — quem decide é o banco, conforme exista lembrete ou pesquisa aguardando resposta.
 */
export function interpretarResposta(texto: string): RespostaInterpretada | null {
  if (texto.length > 40 || /^\s*[-+]/.test(texto)) return null; // "-1" não é "1"
  const t = normalizar(texto);
  if (!t) return null;
  const r: RespostaInterpretada = {};
  if (t in PALAVRAS) r.acao = PALAVRAS[t];
  if (/^(10|[0-9])$/.test(t)) r.nota = Number(t);
  return r.acao || r.nota !== undefined ? r : null;
}

/**
 * JIDs brasileiros costumam vir sem o 9º dígito (ou com ele, conforme o cadastro).
 * Devolve as variações em E.164 para casar com o telefone do cliente.
 */
export function variantesTelefoneBR(digitos: string): string[] {
  const d = digitos.replace(/\D/g, "");
  const v = new Set<string>([`+${d}`]);
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    const resto = d.slice(4);
    if (resto.length === 8 && /^[6-9]/.test(resto)) v.add(`+55${ddd}9${resto}`);
    if (resto.length === 9 && resto[0] === "9") v.add(`+55${ddd}${resto.slice(1)}`);
  }
  return [...v];
}

export function textoDeConfirmacao(resultado: string, quando?: { data: string; hora: string }): string | null {
  switch (resultado) {
    case "confirmado":
      return quando ? `Consulta confirmada para ${quando.data} às ${quando.hora}. Até lá! ✅` : "Consulta confirmada. Até lá! ✅";
    case "ja_confirmado":
      return "Sua consulta já estava confirmada. Até lá!";
    case "sinal_pendente":
      return "Para confirmar sua consulta é preciso pagar o sinal. Nossa equipe vai entrar em contato com você.";
    case "cancelado":
      return "Sua consulta foi cancelada. Quando quiser reagendar, é só nos chamar.";
    case "remarcar":
      return "Certo! Nossa equipe vai entrar em contato para remarcar a sua consulta.";
    case "nota_registrada":
      return "Obrigado pela avaliação! 💚";
    default:
      return null;
  }
}
