import "server-only";
import { executarJobs } from "@/modules/jobs/executar";
import { processarMarketing } from "@/modules/marketing/runner";
import { soTelas } from "@/lib/modo";
import { reconectarTodas } from "./aparelho";
import { rodada } from "./motor";

const g = globalThis as typeof globalThis & { __rotinas?: boolean };
const INTERVALO_MS = 60_000;

/**
 * Chamado uma vez quando o servidor inicia: reconecta o WhatsApp e passa a executar as rotinas
 * (lembretes, campanhas, agente, Google) a cada minuto. Como o processo já precisa ficar ligado
 * por causa da conexão, não é necessário cron externo.
 */
export function iniciarServicos(): void {
  if (g.__rotinas || soTelas()) return;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.ENCRYPTION_KEY) {
    console.warn("[servicos] Supabase ou ENCRYPTION_KEY não configurados: WhatsApp e rotinas automáticas desligados.");
    return;
  }
  g.__rotinas = true;

  let restaurado = false;
  let ultimoErro = "";
  const ciclo = async () => {
    try {
      if (!restaurado) {
        await reconectarTodas();
        restaurado = true;
      }
      const { erros } = await executarJobs();
      const resumo = erros.join(" | ");
      if (resumo && resumo !== ultimoErro) console.error("[servicos] rotinas com erro:", resumo);
      ultimoErro = resumo;
    } catch (e) {
      const m = e instanceof Error ? e.message : "erro desconhecido";
      if (m !== ultimoErro) console.error("[servicos] banco indisponível?", m);
      ultimoErro = m;
    } finally {
      setTimeout(ciclo, INTERVALO_MS); // só agenda a próxima depois de terminar: rodadas nunca se sobrepõem
    }
  };
  void ciclo();

  // equipe de marketing em ciclo à parte: criar um vídeo leva minutos e não pode atrasar as rotinas acima
  let erroMarketing = "";
  const cicloMarketing = async () => {
    try {
      await processarMarketing();
      erroMarketing = "";
    } catch (e) {
      const m = e instanceof Error ? e.message : "erro desconhecido";
      if (m !== erroMarketing) console.error("[marketing]", m.slice(0, 300));
      erroMarketing = m;
    } finally {
      setTimeout(cicloMarketing, 20_000);
    }
  };
  void cicloMarketing();

  // pedidos feitos pelas telas da Vercel (enviar mensagem, conectar...), pela fila do banco
  let erroMotor = "";
  const cicloMotor = async () => {
    let espera = 5000;
    try {
      espera = await rodada();
      erroMotor = "";
    } catch (e) {
      const m = e instanceof Error ? e.message : "erro desconhecido";
      if (m !== erroMotor) console.error("[motor]", m.slice(0, 300));
      erroMotor = m;
    } finally {
      setTimeout(cicloMotor, espera);
    }
  };
  void cicloMotor();
}
