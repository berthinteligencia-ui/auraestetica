import "server-only";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { textoDaCampanha } from "@/modules/crm/schema";
import { enviarTexto } from "@/modules/whatsapp/conexao";

type Reservado = { destinatario_id: string; clinica: string; telefone: string; nome_cliente: string; mensagem: string };

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Intervalo irregular (1,5–3 s) entre envios: reduz o risco de bloqueio do número. */
const intervalo = () => 1500 + Math.floor(Math.random() * 1500);

/**
 * Envia mensagens de campanha. O banco decide TUDO que é regra (elegibilidade recalculada, horário
 * silencioso, teto diário, agendamento) e a reserva é AT-MOST-ONCE: o que falha vira "falhou" e
 * nunca é reenviado sozinho. Poucos envios por rodada (o cron roda a cada poucos minutos).
 */
export async function processarCampanhas(limite = 10): Promise<{ reservados: number; enviados: number; falhas: number }> {
  const admin = criarClienteAdmin();
  const { data, error } = await admin.rpc("campanhas_reservar", { p_limite: limite });
  if (error) throw new Error(`campanhas_reservar: ${error.message}`);
  const itens = (data ?? []) as Reservado[];

  let enviados = 0;
  let falhas = 0;
  for (const [i, it] of itens.entries()) {
    const marcar = (ok: boolean, erro?: string, mensagemId?: string | null) =>
      admin.rpc("campanhas_marcar", { p_id: it.destinatario_id, p_ok: ok, p_erro: erro ?? null, p_mensagem_id: mensagemId ?? null });
    try {
      const mensagemId = await enviarTexto(it.clinica, it.telefone, textoDaCampanha(it.mensagem, it.nome_cliente));
      await marcar(true, undefined, mensagemId);
      enviados += 1;
    } catch (e) {
      await marcar(false, e instanceof Error ? e.message : "falha no envio");
      falhas += 1;
    }
    if (i < itens.length - 1) await dormir(intervalo());
  }
  return { reservados: itens.length, enviados, falhas };
}
