import "server-only";
import { jidNormalizedUser, type WAMessageKey, type WAMessageUpdate } from "baileys";
import { cifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { textoDoConteudo } from "./extrair";

type Tipo = "entrega" | "reacao" | "edicao" | "apagada";
type TelefoneDoLid = (lid: string) => Promise<string | null>;
const LIDA = 4; // DELIVERY_ACK = 3, READ = 4, PLAYED = 5
const APAGADA = 1; // WAMessageStubType.REVOKE
/** o aviso de entrega pode chegar antes de o envio terminar de ser registrado (resposta em partes) */
const NOVAS_TENTATIVAS_MS = [3_000, 15_000];

async function registrar(clinicaId: string, chave: WAMessageKey, tipo: Tipo, valor: string, doCelular: boolean, telefoneDoLid?: TelefoneDoLid): Promise<boolean> {
  if (!chave.id || !chave.remoteJid) return false;
  const jid = jidNormalizedUser(chave.remoteJid);
  const outros = tipo === "entrega" ? [] : [chave.remoteJidAlt, jid.endsWith("@lid") ? await telefoneDoLid?.(jid).catch(() => null) : null];
  const { data, error } = await criarClienteAdmin().rpc("mensagem_evento", {
    p_clinica: clinicaId,
    p_jids: [jid, ...outros.flatMap((x) => (x ? [jidNormalizedUser(x)] : []))],
    p_provedor_id: chave.id,
    p_celular: doCelular,
    p_tipo: tipo,
    p_valor: valor,
  });
  if (error) {
    if (/schema cache|does not exist/i.test(error.message)) return true; // banco ainda sem a migration 0024
    throw new Error(error.message);
  }
  return data === true;
}

/** Entregue/lida: em segundo plano, sem segurar a fila de mensagens. */
export async function receberEntrega(clinicaId: string, u: WAMessageUpdate): Promise<void> {
  const status = Number(u.update.status ?? 0);
  if (status < 3 || !u.key.fromMe) return;
  const valor = status >= LIDA ? "2" : "1";
  if (await registrar(clinicaId, u.key, "entrega", valor, true)) return;
  for (const ms of NOVAS_TENTATIVAS_MS) {
    await new Promise((f) => setTimeout(f, ms).unref?.());
    if (await registrar(clinicaId, u.key, "entrega", valor, true)) return;
  }
}

/** Edição ou exclusão feita pelo cliente, ou pela clínica no celular. */
export async function receberMudanca(clinicaId: string, u: WAMessageUpdate, telefoneDoLid: TelefoneDoLid): Promise<void> {
  const doCelular = u.key.fromMe === true;
  if (u.update.messageStubType === APAGADA) return void (await registrar(clinicaId, u.key, "apagada", cifrar(""), doCelular, telefoneDoLid));
  const novo = textoDoConteudo(u.update.message?.editedMessage?.message);
  if (!novo) return;
  // o que saiu pelo sistema leva o nome na primeira linha, que aqui não faz parte do texto
  const texto = doCelular ? novo.texto.replace(/^\*[^*\n]+:\*\n/, "") : novo.texto;
  await registrar(clinicaId, u.key, "edicao", cifrar(texto), doCelular, telefoneDoLid);
}

export async function receberReacao(clinicaId: string, r: { key: WAMessageKey; reaction: { text?: string | null; key?: WAMessageKey | null } }, telefoneDoLid: TelefoneDoLid): Promise<void> {
  const quem = r.reaction.key;
  if (!quem) return;
  // o endereço da conversa vem de quem reagiu, não do que a pessoa informou como alvo
  await registrar(clinicaId, { ...r.key, remoteJid: quem.remoteJid, remoteJidAlt: quem.remoteJidAlt }, "reacao", (r.reaction.text ?? "").slice(0, 32), quem.fromMe === true, telefoneDoLid);
}
