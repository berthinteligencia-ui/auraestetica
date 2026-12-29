import type { Ferramenta } from "../ferramentas";

export type Turno = { role: "user" | "assistant"; content: string };
/** Imagem (ou vídeo, só no Gemini) que a IA deve olhar junto com a última mensagem. */
export type Anexo = { mime: string; base64: string };
export type EntradaIa = { estavel: string; variavel: string; historico: Turno[]; ferramentas: Ferramenta[]; anexos?: Anexo[] };
export type Chamada = { id: string; nome: string; args: unknown };
export type ResultadoChamada = { id: string; nome: string; texto: string; erro: boolean };
/** Ou a IA terminou (texto), ou pediu ferramentas. Qualquer outra parada vira erro. */
export type Rodada = { texto: string; chamadas: null } | { texto: null; chamadas: Chamada[] };

/** Uma conversa com a IA. Cada provedor guarda o histórico no próprio formato, sempre só acrescentando. */
export interface SessaoIa {
  rodada(resultados: ResultadoChamada[] | null, prazoMs: number): Promise<Rodada>;
}
