import "server-only";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { processarAlertas } from "@/modules/alertas/runner";
import { processarPendentes } from "@/modules/agente/runner";
import { limparMidias } from "@/modules/conversas/midia";
import { processarCampanhas } from "@/modules/campanhas/runner";
import { processarGoogle, type ResultadoGoogle } from "@/modules/google/sync";
import { processarLembretes } from "@/modules/lembretes/runner";

export type ResultadoJobs = {
  sinaisLiberados: number;
  respostasAgente: number;
  avisosEquipe: number;
  lembretes: { reservados: number; enviados: number; falhas: number };
  campanhas: { reservados: number; enviados: number; falhas: number };
  google: ResultadoGoogle;
  erros: string[];
};

/**
 * Um único ponto de entrada para todas as rotinas periódicas (chamado a cada minuto pelo próprio servidor; ver whatsapp/inicializacao.ts).
 * Cada tarefa é isolada: uma falha não impede as outras. Fases seguintes acrescentam tarefas aqui.
 */
export async function executarJobs(): Promise<ResultadoJobs> {
  const r: ResultadoJobs = { sinaisLiberados: 0, respostasAgente: 0, avisosEquipe: 0, lembretes: { reservados: 0, enviados: 0, falhas: 0 }, campanhas: { reservados: 0, enviados: 0, falhas: 0 }, google: { configurado: false, enviados: 0, falhasEnvio: 0, calendariosSincronizados: 0, eventosProcessados: 0, erros: [] }, erros: [] };

  try {
    const { data, error } = await criarClienteAdmin().rpc("agenda_liberar_expirados");
    if (error) throw new Error(error.message);
    r.sinaisLiberados = (data ?? []).length;
  } catch (e) {
    r.erros.push(`liberar_expirados: ${(e as Error).message}`);
  }

  // quem está esperando na conversa vem antes de tudo
  try {
    r.respostasAgente = await processarPendentes();
  } catch (e) {
    r.erros.push(`agente: ${(e as Error).message}`);
  }

  try {
    r.avisosEquipe = await processarAlertas();
  } catch (e) {
    r.erros.push(`avisos: ${(e as Error).message}`);
  }

  try {
    r.lembretes = await processarLembretes();
  } catch (e) {
    r.erros.push(`lembretes: ${(e as Error).message}`);
  }
  // lembretes (transacionais) vêm antes: campanhas nunca atrasam um aviso de consulta
  try {
    r.campanhas = await processarCampanhas();
  } catch (e) {
    r.erros.push(`campanhas: ${(e as Error).message}`);
  }
  try {
    await limparMidias();
  } catch (e) {
    r.erros.push(`midias: ${(e as Error).message}`);
  }
  try {
    r.google = await processarGoogle();
    r.erros.push(...r.google.erros);
  } catch (e) {
    r.erros.push(`google: ${(e as Error).message}`);
  }
  return r;
}
