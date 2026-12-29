import "server-only";
import { soTelas } from "@/lib/modo";
import type { ArquivoEnvio, Citada, OpcoesEnvio } from "./aparelho";
import { pedir, pedirSemEsperar, situacaoDoMotor } from "./fila";
import type { SituacaoWhatsapp } from "./utils";

/**
 * Porta de entrada do WhatsApp para o resto do sistema. No computador que fica ligado, fala direto com o
 * aparelho; na Vercel, deixa o pedido na fila do banco e espera o motor responder (fila.ts e motor.ts).
 * O aparelho é carregado só quando usado: as telas da Vercel não carregam a biblioteca do WhatsApp.
 */
export { ErroDesconectado, ErroNumero, ErroWhatsapp } from "./erros";
export type { ArquivoEnvio, Citada, OpcoesEnvio };

const aparelho = () => import("./aparelho");
const ENVIO_MS = 75_000; // procurar o número (30 s) + enviar (30 s) + folga
const ARQUIVO_MS = 150_000;

export async function situacao(clinicaId: string): Promise<SituacaoWhatsapp> {
  return soTelas() ? situacaoDoMotor(clinicaId) : (await aparelho()).situacao(clinicaId);
}
export async function conectar(clinicaId: string, telefone?: string): Promise<SituacaoWhatsapp> {
  return soTelas() ? pedir(clinicaId, { acao: "conectar", telefone }, 45_000) : (await aparelho()).conectar(clinicaId, telefone);
}
export async function desconectar(clinicaId: string): Promise<void> {
  if (soTelas()) await pedir(clinicaId, { acao: "desconectar" }, 45_000);
  else await (await aparelho()).desconectar(clinicaId);
}
export async function enviarTexto(clinicaId: string, destino: string, texto: string, opcoes: OpcoesEnvio = {}): Promise<string | null> {
  return soTelas() ? pedir(clinicaId, { acao: "enviarTexto", destino, texto, opcoes }, ENVIO_MS) : (await aparelho()).enviarTexto(clinicaId, destino, texto, opcoes);
}
/** Mensagens automáticas: só o motor envia. */
export async function enviarTextoComEspera(clinicaId: string, destino: string, texto: string): Promise<string | null> {
  return soTelas() ? enviarTexto(clinicaId, destino, texto) : (await aparelho()).enviarTextoComEspera(clinicaId, destino, texto);
}
/** caminho: onde o arquivo já está guardado (cifrado). A fila leva só o caminho, nunca o conteúdo. */
export async function enviarArquivo(clinicaId: string, destino: string, a: ArquivoEnvio & { caminho: string }, opcoes: OpcoesEnvio = {}): Promise<string | null> {
  if (!soTelas()) return (await aparelho()).enviarArquivo(clinicaId, destino, a, opcoes);
  const { classe, mime, voz, nome, legenda, caminho } = a;
  return pedir(clinicaId, { acao: "enviarArquivo", destino, arquivo: { classe, mime, voz, nome, legenda, caminho }, opcoes }, ARQUIVO_MS);
}
export async function editarNoWhatsapp(clinicaId: string, destino: string, id: string, texto: string): Promise<void> {
  if (soTelas()) await pedir(clinicaId, { acao: "editar", destino, id, texto }, ENVIO_MS);
  else await (await aparelho()).editarNoWhatsapp(clinicaId, destino, id, texto);
}
export async function apagarNoWhatsapp(clinicaId: string, destino: string, ids: string[]): Promise<void> {
  if (soTelas()) await pedir(clinicaId, { acao: "apagar", destino, ids }, ENVIO_MS);
  else await (await aparelho()).apagarNoWhatsapp(clinicaId, destino, ids);
}
export async function reagirNoWhatsapp(clinicaId: string, destino: string, id: string, minha: boolean, emoji: string): Promise<void> {
  if (soTelas()) await pedir(clinicaId, { acao: "reagir", destino, id, minha, emoji }, ENVIO_MS);
  else await (await aparelho()).reagirNoWhatsapp(clinicaId, destino, id, minha, emoji);
}
/** Nunca lança erro nem espera o WhatsApp. Aguarde a chamada: na Vercel, o que sobra depois da resposta é cortado. */
export async function marcarLidasNoWhatsapp(clinicaId: string, jid: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  if (soTelas()) await pedirSemEsperar(clinicaId, { acao: "marcarLidas", jid, ids });
  else void (await aparelho()).marcarLidasNoWhatsapp(clinicaId, jid, ids);
}
/** Mostra "digitando…" até parar() ser chamado. Só o motor usa. */
export function mostrarDigitando(clinicaId: string, jid: string | null): { parar: () => void } {
  if (soTelas()) return { parar: () => {} };
  let parado = false;
  let atual: { parar: () => void } | null = null;
  void aparelho().then((a) => { if (!parado) atual = a.mostrarDigitando(clinicaId, jid); });
  return { parar: () => { parado = true; atual?.parar(); } };
}
/** Só o motor: na Vercel, use pedirArquivoAoMotor e leia do armazenamento. */
export async function baixarDoWhatsapp(...a: Parameters<typeof import("./aparelho").baixarDoWhatsapp>): Promise<Buffer> {
  return (await aparelho()).baixarDoWhatsapp(...a);
}
/** Pede que o motor baixe e guarde o arquivo de uma mensagem. */
export async function pedirArquivoAoMotor(clinicaId: string, mensagemId: string): Promise<void> {
  await pedir(clinicaId, { acao: "guardarMidia", mensagemId }, ARQUIVO_MS);
}
