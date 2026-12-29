import { jidNormalizedUser, normalizeMessageContent, type WAMessage } from "baileys";

export type MensagemRecebida = {
  id: string;
  /** endereço para responder: <número>@s.whatsapp.net ou <id>@lid */
  jid: string;
  /** só dígitos; null quando o WhatsApp esconde o número (LID sem correspondência conhecida) */
  telefone: string | null;
  doCelular: boolean;
  nome: string | null;
  tipo: "texto" | "midia";
  texto: string;
  /** imagem, áudio ou PDF que pode ser baixado */
  midia: Midia | null;
  quando: Date;
  /** id da mensagem que esta responde */
  citada: string | null;
  encaminhada: boolean;
};
export type Midia = { mime: string; tamanho: number | null; ref: Pick<WAMessage, "key" | "message"> };

const LIMITE_TEXTO = 8000;
const PESSOA = /^\d+@(s\.whatsapp\.net|lid)$/;
const digitos = (jid: string | null | undefined) => (jid ? (/^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid)?.[1] ?? null) : null);

/** Texto legível de uma mensagem. Mídia vira um marcador ("[áudio]"), seguido da legenda ou do nome do arquivo. */
export function textoDoConteudo(m: WAMessage["message"]): { tipo: "texto" | "midia"; texto: string } | null {
  const c = normalizeMessageContent(m);
  if (!c) return null;
  const texto = c.conversation || c.extendedTextMessage?.text || c.buttonsResponseMessage?.selectedDisplayText || c.templateButtonReplyMessage?.selectedDisplayText || c.listResponseMessage?.title;
  if (texto?.trim()) return { tipo: "texto", texto: texto.trim() };
  const midia = (rotulo: string, legenda?: string | null) => ({ tipo: "midia" as const, texto: [`[${rotulo}]`, legenda?.trim()].filter(Boolean).join(" ") });
  if (c.audioMessage) return midia("áudio");
  if (c.imageMessage) return midia("imagem", c.imageMessage.caption);
  if (c.videoMessage) return midia("vídeo", c.videoMessage.caption);
  if (c.documentMessage) return midia("documento", c.documentMessage.caption || c.documentMessage.fileName);
  if (c.stickerMessage) return midia("figurinha");
  if (c.locationMessage || c.liveLocationMessage) return midia("localização");
  if (c.contactMessage || c.contactsArrayMessage) return midia("contato");
  return null; // reações, edições, confirmações e mensagens de controle
}

const MIME_ACEITO = /^(image\/(jpeg|png|webp|gif)|audio\/[a-z0-9.+-]+|application\/pdf)$/;

/** O necessário para baixar o arquivo depois. Foto de "visualização única" não é guardada. */
function extrairMidia(m: WAMessage): Midia | null {
  const b = m.message?.ephemeralMessage?.message ?? m.message;
  if (b?.viewOnceMessage || b?.viewOnceMessageV2 || b?.viewOnceMessageV2Extension) return null;
  const c = normalizeMessageContent(m.message);
  const tipo = c?.imageMessage ? "imageMessage" : c?.audioMessage ? "audioMessage" : c?.documentMessage ? "documentMessage" : null;
  const a = tipo && c?.[tipo];
  const mime = a?.mimetype?.split(";")[0].trim().toLowerCase() ?? "";
  // o endereço vem de quem mandou a mensagem: só vale um caminho dentro do servidor de mídia do WhatsApp
  if (!tipo || !a || !a.mediaKey || !a.directPath?.startsWith("/") || !MIME_ACEITO.test(mime)) return null;
  if ("viewOnce" in a && a.viewOnce) return null;
  const { id, remoteJid, fromMe } = m.key;
  const tamanho = Number(a.fileLength ?? 0);
  return {
    mime,
    tamanho: tamanho > 0 ? tamanho : null,
    ref: { key: { id, remoteJid, fromMe }, message: { [tipo]: { url: "", directPath: a.directPath, mediaKey: a.mediaKey, mimetype: a.mimetype, fileSha256: a.fileSha256, fileEncSha256: a.fileEncSha256 } } },
  };
}

/** Lê uma mensagem do WhatsApp; ignora grupos, canais, status e o que não tem conteúdo. */
export async function extrairMensagem(m: WAMessage, telefoneDoLid: (lid: string) => Promise<string | null>): Promise<MensagemRecebida | null> {
  const { id, remoteJid, remoteJidAlt, fromMe } = m.key;
  if (!id || !remoteJid) return null;
  const jid = jidNormalizedUser(remoteJid);
  if (!PESSOA.test(jid)) return null;
  const c = textoDoConteudo(m.message);
  if (!c) return null;
  const telefone = digitos(remoteJid) ?? digitos(remoteJidAlt) ?? digitos(await telefoneDoLid(jid).catch(() => null));
  const contexto = Object.values(normalizeMessageContent(m.message) ?? {}).find((x) => x?.contextInfo)?.contextInfo;
  const segundos = Number(m.messageTimestamp ?? 0);
  return {
    id,
    jid,
    telefone,
    doCelular: fromMe === true,
    nome: fromMe ? null : (m.pushName?.trim() || null),
    tipo: c.tipo,
    texto: c.texto.slice(0, LIMITE_TEXTO),
    midia: c.tipo === "midia" ? extrairMidia(m) : null,
    quando: segundos > 0 ? new Date(segundos * 1000) : new Date(),
    citada: contexto?.stanzaId || null,
    encaminhada: contexto?.isForwarded === true,
  };
}

/** Telefone a gravar no cadastro primeiro: celular brasileiro sempre com o 9º dígito. */
export function ordenarVariantes(variantes: string[]): string[] {
  const comNove = (t: string) => /^\+55\d{2}9\d{8}$/.test(t);
  return [...variantes].sort((a, b) => Number(comNove(b)) - Number(comNove(a)));
}
