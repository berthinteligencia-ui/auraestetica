/** IAs disponíveis para o assistente (sem I/O: também usado no navegador). */
export const PROVEDORES = ["claude", "gemini"] as const;
export type Provedor = (typeof PROVEDORES)[number];
export type ModeloIa = { id: string; nome: string };
export type Ia = { provedor: Provedor; modelo: string; chave: string };

export const DADOS_PROVEDOR: Record<Provedor, { rotulo: string; empresa: string; ondeCriar: string; sugeridos: string[] }> = {
  // sugeridos: o primeiro que existir na lista da conta vem marcado
  claude: { rotulo: "Claude", empresa: "Anthropic", ondeCriar: "https://platform.claude.com/settings/keys", sugeridos: ["claude-opus-5-6"] },
  gemini: { rotulo: "Gemini", empresa: "Google", ondeCriar: "https://aistudio.google.com/apikey", sugeridos: ["gemini-3.8-flash", "gemini-3.6-flash"] },
};

export const MODELO_VALIDO = /^[A-Za-z0-9._-]{1,100}$/;
export const ehProvedor = (v: unknown): v is Provedor => PROVEDORES.includes(v as Provedor);

/** Falha vinda da IA, com mensagem que pode ser mostrada ao administrador (nunca contém a chave). */
export class ErroIa extends Error {
  constructor(
    mensagem: string,
    public status?: number,
  ) {
    super(mensagem);
  }
}

/** Por que o Gemini respondeu 429 e quanto ele pede para esperar (null = esperar não adianta). */
export function limiteGemini(corpo: string): { mensagem: string; esperarMs: number | null; cota: string } {
  let erro: { message?: string; details?: { violations?: { quotaId?: string; quotaValue?: string }[]; retryDelay?: string }[] } = {};
  try {
    erro = (JSON.parse(corpo) as { error?: typeof erro }).error ?? {};
  } catch {
    // corpo fora do formato: trata como limite passageiro
  }
  const detalhes = Array.isArray(erro.details) ? erro.details : [];
  const violacoes = detalhes.flatMap((d) => d.violations ?? []);
  const cota = violacoes.map((v) => v.quotaId ?? "").filter(Boolean).join(", ").slice(0, 200);
  if (/prepay|credits? (are|is|have been) (depleted|exhausted)/i.test(erro.message ?? "")) return { mensagem: "Acabou o crédito da conta do Gemini. Coloque crédito no Google AI Studio.", esperarMs: null, cota };
  if (/\blimit: 0\b/.test(erro.message ?? "") || violacoes.some((v) => v.quotaValue === "0")) return { mensagem: "Este modelo do Gemini não tem uso gratuito na sua conta. Escolha outro modelo ou ative o pagamento no Google AI Studio.", esperarMs: null, cota };
  if (/PerDay/i.test(cota)) return { mensagem: "O limite diário de uso do Gemini acabou. Ative o pagamento no Google AI Studio, escolha outro modelo ou espere até amanhã.", esperarMs: null, cota };
  const segundos = Number.parseFloat(detalhes.find((d) => d.retryDelay)?.retryDelay ?? "");
  return { mensagem: "Limite de uso do Gemini atingido (muitos pedidos seguidos ou falta de crédito na conta).", esperarMs: Number.isFinite(segundos) ? Math.ceil(segundos * 1000) + 500 : 5_000, cota };
}

export function erroPorStatus(provedor: Provedor, status: number | undefined): ErroIa {
  const { rotulo } = DADOS_PROVEDOR[provedor];
  const texto =
    status === 401 || status === 403
      ? `O ${rotulo} recusou a chave. Confira se ela foi copiada inteira e se está ativa.`
      : status === 404
        ? `Este modelo não está disponível para a sua conta do ${rotulo}. Escolha outro.`
        : status === 429
          ? `Limite de uso ou falta de crédito na conta do ${rotulo}.`
          : status === 400
            ? `O ${rotulo} recusou o pedido. Confira a chave, o crédito da conta ou escolha outro modelo.`
            : `O ${rotulo} não respondeu${status ? ` (erro ${status})` : ""}. Tente de novo em instantes.`;
  return new ErroIa(texto, status);
}
