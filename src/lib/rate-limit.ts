import "server-only";
import { headers } from "next/headers";

/**
 * Limitador simples em memória (janela fixa) para as ações públicas (login, recuperação).
 * LIMITAÇÃO: em ambiente serverless cada instância tem a própria memória, então isto é só
 * uma defesa em profundidade; o Supabase Auth aplica seus próprios limites por IP/e-mail.
 * Rotas públicas de webhook (Fases 3 e 5) usarão limite persistido no Postgres.
 */
const janelas = new Map<string, { inicio: number; n: number }>();

export function excedeuLimite(chave: string, max: number, janelaMs: number): boolean {
  const agora = Date.now();
  const j = janelas.get(chave);
  if (!j || agora - j.inicio > janelaMs) {
    janelas.set(chave, { inicio: agora, n: 1 });
    if (janelas.size > 5000) for (const [k, v] of janelas) if (agora - v.inicio > janelaMs) janelas.delete(k);
    return false;
  }
  j.n += 1;
  return j.n > max;
}

export async function ipDaRequisicao(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "desconhecido";
}
