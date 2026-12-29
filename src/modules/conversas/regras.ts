/** O que pode ser feito com cada mensagem (sem I/O: a tela e o servidor usam a mesma regra). */
import { MAX_ENVIO_BYTES } from "./arquivo";

export type MensagemRegra = {
  autor: "cliente" | "bot" | "usuario" | "celular" | "sistema";
  autor_id: string | null;
  tipo?: string;
  status: string;
  created_at: string;
  provedor_id?: string | null;
  provedor_extras?: string[] | null;
  apagada_em?: string | null;
  midia_mime?: string | null;
  midia_tamanho?: number | null;
};

export const MAX_DESTINOS = 5; // mesmo limite do WhatsApp
/** o WhatsApp aceita edição até 15 min; 1 min de folga para o caminho */
const EDITAR_MS = 14 * 60_000;
/** o WhatsApp aceita por pouco mais de 2 dias */
const APAGAR_MS = 48 * 60 * 60_000;

const idade = (m: MensagemRegra, agora: number) => agora - new Date(m.created_at).getTime();
export const estaNoWhatsapp = (m: MensagemRegra) => Boolean(m.provedor_id) && !m.apagada_em && m.status !== "falhou";

/** Só quem escreveu edita: a mensagem chega ao cliente com o nome dessa pessoa. */
export const podeEditar = (m: MensagemRegra, usuarioId: string, agora = Date.now()) =>
  estaNoWhatsapp(m) && m.autor === "usuario" && m.autor_id === usuarioId && m.tipo === "texto" && !m.provedor_extras?.length && idade(m, agora) < EDITAR_MS;

/** Resposta em partes e áudio têm mais de um id no WhatsApp; nos antigos eles não foram guardados. */
export const podeApagarParaTodos = (m: MensagemRegra, agora = Date.now()) =>
  estaNoWhatsapp(m) && m.autor !== "cliente" && idade(m, agora) < APAGAR_MS && (Array.isArray(m.provedor_extras) || !(m.autor === "bot" || (m.autor === "usuario" && m.midia_mime?.startsWith("audio/"))));

/** Vídeo, figurinha, contato e localização não ficam guardados: só o marcador, que não faz sentido encaminhar. */
export const podeEncaminhar = (m: MensagemRegra) =>
  !m.apagada_em && (m.tipo === "midia" ? Boolean(m.midia_mime) && !/webp|gif/.test(m.midia_mime!) && (m.midia_tamanho ?? 0) <= MAX_ENVIO_BYTES : true);

/** Para comparar textos sem diferenciar acento nem maiúscula. */
export const normalizar = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
