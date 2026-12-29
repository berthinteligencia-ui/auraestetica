/** Ritmo de conversa: divide a resposta em mensagens curtas e calcula o tempo de digitação (funções puras). */
const MAX_MENSAGENS = 4;
/** parágrafo maior que isso é quebrado entre frases */
const TAMANHO_BOM = 140;
/** Fim de frase (com o emoji que a acompanha) seguido de maiúscula; "Dr. Paulo" e "Av. Brasil" não contam. */
const ENTRE_FRASES = /(?<=[.!?…](?:\s?\p{Extended_Pictographic}\uFE0F?)*)(?<!(?<!\p{L})(?:Dr|Dra|Sr|Sra|Av|Prof|Profa|R)\.)\s+(?=\p{Lu})/u;

function quebrarParagrafo(p: string): string[] {
  if (p.length <= TAMANHO_BOM || p.includes("\n")) return [p]; // listas ficam inteiras
  const r: string[] = [];
  for (const frase of p.split(ENTRE_FRASES)) {
    const anterior = r.at(-1);
    if (anterior !== undefined && anterior.length + frase.length < TAMANHO_BOM) r[r.length - 1] = `${anterior} ${frase}`;
    else r.push(frase);
  }
  return r;
}

/** Cada parágrafo vira uma mensagem, e os longos viram mais de uma. Lista fica junto da frase que a apresenta; o que passar do limite vai na última. */
export function dividirMensagens(texto: string): string[] {
  const partes: string[] = [];
  for (const p of texto.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean).flatMap(quebrarParagrafo)) {
    const anterior = partes.at(-1);
    if (anterior !== undefined && (anterior.endsWith(":") || /^([-•*]\s|\d+[.)]\s)/.test(p) || partes.length === MAX_MENSAGENS)) partes[partes.length - 1] = `${anterior}\n\n${p}`;
    else partes.push(p);
  }
  return partes;
}

/**
 * Tempo "digitando" em ms, com uma variação para não sair sempre igual. As mensagens seguintes são mais
 * rápidas: todas precisam sair antes de o assistente começar a responder uma mensagem nova do cliente.
 */
export function tempoDigitando(texto: string, primeira: boolean, sorteio = Math.random()): number {
  const [min, max] = primeira ? [3_000, 9_000] : [1_200, 3_000];
  return Math.round(Math.min(max, Math.max(min, texto.length * 45)) * (0.85 + sorteio * 0.3));
}
