import "server-only";
import type { WAMessage } from "baileys";
import { cifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { iaDaClinica } from "@/modules/agente/dados";
import { tratarRespostaDaEquipe } from "@/modules/alertas/resposta";
import { processarConversa } from "@/modules/agente/runner";
import { formatarDataHora, interpretarResposta, textoDeConfirmacao, variantesTelefoneBR } from "@/modules/lembretes/utils";
import { enviarTexto } from "@/modules/whatsapp/conexao";
import { guardarMidia } from "./midia";
import { extrairMensagem, ordenarVariantes, type MensagemRecebida } from "./extrair";

const TEXTO_SAIR = "Pronto! Você não receberá mais mensagens promocionais. Os avisos das suas consultas continuam normalmente.";
/** junta mensagens picadas em uma só resposta */
const ATRASO_BOT_SEG = 8;
/** mensagem mais velha que isso (servidor ficou desligado) fica para a equipe */
const IDADE_MAXIMA_BOT_MS = 60 * 60_000;

/**
 * Trata uma mensagem que chegou pelo WhatsApp:
 *  1) registra na caixa de entrada (cifrada), criando lead e conversa se preciso;
 *  2) respostas curtas a lembretes (1/2/3, nota, SAIR) são aplicadas por regra fixa, sem IA;
 *  3) o resto vai para a fila do agente, se ele estiver ligado, mesmo que a equipe tenha respondido antes.
 */
export async function receberMensagem(clinicaId: string, bruta: WAMessage, telefoneDoLid: (lid: string) => Promise<string | null>): Promise<void> {
  const msg = await extrairMensagem(bruta, telefoneDoLid);
  if (!msg) return void console.log("[conversas] ignorada: grupo, status, reação ou mensagem sem conteúdo legível");

  // alguém da equipe respondendo um aviso: não é cliente, não vira conversa
  if (await tratarRespostaDaEquipe(clinicaId, msg, atenderEmSegundoPlano)) return;

  let conversaId: string | null = null;
  try {
    const r = await registrar(clinicaId, msg);
    if (r && !r.nova) return; // reentrega: já foi tratada
    conversaId = r?.conversa_id ?? null;
    console.log(r ? "[conversas] mensagem registrada" : `[conversas] não registrada: ${msg.doCelular ? "enviada pelo celular para quem ainda não tem conversa" : "o WhatsApp não informou o número do contato"}`);
  } catch (e) {
    // sem a caixa de entrada, a resposta ao lembrete ainda precisa valer
    console.error("[conversas] registrar:", e instanceof Error ? e.message : "erro");
  }
  // complemento da tela (antes da migration 0024 a função não existe): uma falha aqui não atrapalha o atendimento
  if (conversaId && (msg.citada || msg.encaminhada)) await criarClienteAdmin().rpc("mensagem_contexto", { p_conversa: conversaId, p_provedor_id: msg.id, p_citada: msg.citada, p_encaminhada: msg.encaminhada });
  // em segundo plano: um arquivo grande não atrasa as próximas mensagens
  if (conversaId && msg.midia) void guardarMidia(conversaId, msg.id, msg.midia).catch((e) => console.error("[midia] baixar:", e instanceof Error ? e.message : "erro"));
  if (msg.doCelular) return;

  if (msg.tipo === "texto" && msg.telefone && (await tratarRespostaCurta(clinicaId, conversaId, msg))) return;

  if (!conversaId || Date.now() - msg.quando.getTime() > IDADE_MAXIMA_BOT_MS || !(await iaDaClinica(clinicaId))) return;
  // a conversa fica sempre com o assistente: se a equipe entrou nela, ele volta quando o cliente escreve
  const volta = await criarClienteAdmin().from("conversas").update({ modo: "bot", responsavel_id: null }).eq("id", conversaId).eq("modo", "humano");
  if (volta.error) throw new Error(volta.error.message);
  const { data: naFila, error } = await criarClienteAdmin().rpc("conversa_bot_agendar", { p_conversa: conversaId, p_atraso_seg: ATRASO_BOT_SEG });
  if (error) throw new Error(error.message);
  // se o processo cair antes disto, a rotina de cada minuto encontra a conversa na fila
  if (naFila) setTimeout(() => atenderEmSegundoPlano(conversaId), ATRASO_BOT_SEG * 1000 + 250);
}

function atenderEmSegundoPlano(conversaId: string): void {
  void processarConversa(conversaId).catch((e) => console.error("[agente]", e instanceof Error ? e.message : "erro"));
}

async function registrar(clinicaId: string, msg: MensagemRecebida): Promise<{ conversa_id: string; nova: boolean } | null> {
  const { data, error } = await criarClienteAdmin().rpc("conversa_receber", {
    p_clinica: clinicaId,
    p_jid: msg.jid,
    p_telefones: msg.telefone ? ordenarVariantes(variantesTelefoneBR(msg.telefone)) : [],
    p_nome: msg.nome,
    p_provedor_id: msg.id,
    p_texto_cifrado: cifrar(msg.texto),
    p_tipo: msg.tipo,
    p_do_celular: msg.doCelular,
    p_quando: msg.quando.toISOString(),
  });
  if (error) throw new Error(error.message);
  return ((data ?? [])[0] as { conversa_id: string; nova: boolean } | undefined) ?? null;
}

type Resultado = { resultado: string; inicio: string | null; fuso: string | null };

/** true = a mensagem era resposta a lembrete/pesquisa ou SAIR, e já foi resolvida. */
async function tratarRespostaCurta(clinicaId: string, conversaId: string | null, msg: MensagemRecebida): Promise<boolean> {
  const r = interpretarResposta(msg.texto);
  if (!r || !msg.telefone) return false;
  const admin = criarClienteAdmin();
  const telefones = variantesTelefoneBR(msg.telefone);

  const responder = async (texto: string) => {
    const id = await enviarTexto(clinicaId, msg.jid, texto);
    if (!conversaId) return;
    const { error } = await admin.rpc("conversa_registrar_sistema", { p_conversa: conversaId, p_texto_cifrado: cifrar(texto), p_provedor_id: id });
    if (error) throw new Error(error.message);
  };

  // "SAIR": opt-out de marketing (LGPD). Lembretes de consulta continuam — são transacionais.
  if (r.acao === "sair") {
    const { data, error } = await admin.rpc("registrar_optout_marketing", { p_clinica: clinicaId, p_telefones: telefones });
    if (error) throw new Error(error.message);
    if (Number(data) > 0) await responder(TEXTO_SAIR);
    return true;
  }

  const aplicar = async (acao: string, nota: number | null): Promise<Resultado> => {
    const { data, error } = await admin.rpc("lembretes_processar_resposta", { p_clinica: clinicaId, p_telefones: telefones, p_acao: acao, p_nota: nota });
    if (error) throw new Error(error.message);
    return ((data ?? [])[0] ?? { resultado: "cliente_nao_encontrado", inicio: null, fuso: null }) as Resultado;
  };

  let res: Resultado | null = null;
  if (r.acao) res = await aplicar(r.acao, null);
  // "1/2/3" sem lembrete aguardando resposta podem ser a nota da pesquisa de satisfação
  if ((!res || res.resultado === "sem_lembrete") && r.nota !== undefined) res = await aplicar("nota", r.nota);

  const resposta = res && textoDeConfirmacao(res.resultado, res.inicio && res.fuso ? formatarDataHora(res.inicio, res.fuso) : undefined);
  if (!resposta) return false; // não era resposta a lembrete ("sim" no meio de uma conversa): segue para o agente
  await responder(resposta);
  return true;
}
