import "server-only";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { enviarTextoComEspera, ErroNumero } from "@/modules/whatsapp/conexao";
import { textoDoAviso, type Aviso } from "./utils";

/** Uma falha passageira não pode perder o aviso: ele volta para a fila e sai na rotina do próximo minuto. */
const MAX_TENTATIVAS = 10;
const tentativas = new Map<string, number>();

/** Envia os avisos da fila. Antes da migration 0023 não há fila: não faz nada. */
export async function processarAlertas(limite = 10): Promise<number> {
  const admin = criarClienteAdmin();
  const { data, error } = await admin.rpc("alertas_reservar", { p_limite: limite });
  if (error) {
    if (/schema cache|does not exist/i.test(error.message)) return 0;
    throw new Error(error.message);
  }
  const itens = (data ?? []) as (Aviso & { id: string; clinica_id: string; destino: string })[];
  let enviados = 0;
  for (const [i, it] of itens.entries()) {
    let falha: string | null = null;
    let repetir = false;
    try {
      const provedorId = await enviarTextoComEspera(it.clinica_id, it.destino, textoDoAviso(it));
      // separado: antes da migration 0025 a coluna não existe, e o aviso não pode falhar por isso
      if (provedorId) await admin.from("alertas").update({ provedor_id: provedorId }).eq("id", it.id);
      enviados += 1;
    } catch (e) {
      falha = e instanceof Error ? e.message.slice(0, 300) : "falha no envio";
      const n = (tentativas.get(it.id) ?? 0) + 1;
      repetir = !(e instanceof ErroNumero) && n < MAX_TENTATIVAS;
      if (repetir) tentativas.set(it.id, n);
    }
    if (!repetir) tentativas.delete(it.id);
    const { error: erro } = await admin.from("alertas").update({ status: repetir ? "pendente" : falha ? "falhou" : "enviado", erro: falha }).eq("id", it.id);
    if (erro) throw new Error(erro.message);
    if (i < itens.length - 1) await new Promise((r) => setTimeout(r, 1200)); // ritmo humano
  }
  return enviados;
}
