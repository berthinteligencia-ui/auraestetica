import "server-only";
import { cifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import type { MensagemRecebida } from "@/modules/conversas/extrair";
import { variantesTelefoneBR } from "@/modules/lembretes/utils";
import { enviarTexto } from "@/modules/whatsapp/conexao";

const ORIENTACAO: Record<string, string> = {
  nao_aviso: "Este número recebe os avisos da equipe, então aqui eu só ajudo com os pedidos dos clientes. Para falar de um deles, segure o aviso do cliente e toque em *Responder*.",
  varios: "Há mais de um cliente esperando. Segure o aviso do cliente certo, toque em *Responder* e escreva de novo.",
  sem_texto: "Só consigo repassar texto. Escreva a resposta para o cliente, por favor.",
  sem_conversa: "Este cliente ainda não tem conversa no sistema. Fale com ele pela tela de Conversas.",
  assistente_desligado: "O assistente está desligado, então não consegui repassar. Responda pela tela de Conversas.",
};

/** evita repetir a orientação a cada "ok" ou "obrigado" de quem é da equipe */
const INTERVALO_ORIENTACAO_MS = 10 * 60_000;
const orientados = new Map<string, number>();

/** Quando o WhatsApp esconde o número, ele ainda pode ser conhecido pela conversa já registrada. */
async function telefoneDaConversa(clinicaId: string, jid: string): Promise<string | null> {
  const { data } = await criarClienteAdmin().from("conversas").select("clientes(telefone_e164)").eq("clinica_id", clinicaId).eq("jid", jid).maybeSingle();
  return (data as unknown as { clientes: { telefone_e164: string } | null } | null)?.clientes?.telefone_e164.replace(/\D/g, "") ?? null;
}

/**
 * Mensagem de um número cadastrado para avisos: nunca é atendida como cliente. true = era da equipe e já foi tratada.
 * atender recebe a conversa que o assistente deve concluir.
 */
export async function tratarRespostaDaEquipe(clinicaId: string, msg: MensagemRecebida, atender: (conversaId: string) => void): Promise<boolean> {
  if (msg.doCelular) return false;
  const telefone = msg.telefone ?? (await telefoneDaConversa(clinicaId, msg.jid));
  if (!telefone) return false;
  const { data, error } = await criarClienteAdmin().rpc("alerta_responder", {
    p_clinica: clinicaId,
    p_telefones: variantesTelefoneBR(telefone),
    p_citada: msg.citada,
    p_provedor_id: msg.id,
    p_texto_cifrado: msg.tipo === "texto" ? cifrar(msg.texto.slice(0, 2000)) : null,
  });
  // antes da migration 0025, ou se o banco falhar, segue como mensagem comum
  if (error) {
    if (!/schema cache|does not exist/i.test(error.message)) console.error("[alertas] resposta:", error.message.slice(0, 200));
    return false;
  }
  const r = ((data ?? [])[0] ?? {}) as { resultado?: string; conversa_id?: string | null };
  if (r.resultado === "ok" && r.conversa_id) {
    atender(r.conversa_id);
    return true;
  }
  if (r.resultado === "repetida") return true;
  const texto = r.resultado && ORIENTACAO[r.resultado];
  if (!texto) return false;
  if (r.resultado === "nao_aviso") {
    const chave = `${clinicaId}:${telefone}`;
    if (Date.now() - (orientados.get(chave) ?? 0) < INTERVALO_ORIENTACAO_MS) return true;
    orientados.set(chave, Date.now());
  }
  await enviarTexto(clinicaId, msg.jid, texto);
  return true;
}
