/** Regras do arquivo que a equipe envia ao cliente (sem I/O). */
export const MAX_ENVIO_BYTES = 16 * 1024 * 1024; // limite do WhatsApp para imagem e áudio
/** acima disto o navegador envia direto para o armazenamento (a Vercel corta em 4,5 MB) */
export const MAX_DIRETO_BYTES = 4 * 1024 * 1024;
export const ACEITOS = ".jpg,.jpeg,.png,.pdf,.mp3,.m4a,.aac,.ogg,.opus,.amr";

export type TipoArquivo = { classe: "imagem" | "áudio" | "documento"; mime: string; voz: boolean };

/** Reconhece pelo conteúdo, não pelo nome: um arquivo renomeado não passa. */
export function reconhecer(b: Buffer, mimeInformado: string): TipoArquivo | null {
  const ascii = (de: number, ate: number) => b.subarray(de, ate).toString("latin1");
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { classe: "imagem", mime: "image/jpeg", voz: false };
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return { classe: "imagem", mime: "image/png", voz: false };
  if (ascii(0, 5) === "%PDF-") return { classe: "documento", mime: "application/pdf", voz: false };
  if (ascii(0, 4) === "OggS") return ascii(0, 200).includes("OpusHead") ? { classe: "áudio", mime: "audio/ogg", voz: true } : null; // o WhatsApp só toca Ogg com Opus
  if (ascii(0, 5) === "#!AMR") return { classe: "áudio", mime: "audio/amr", voz: false };
  // o mesmo formato serve para vídeo: só aceita se for áudio
  if (ascii(4, 8) === "ftyp") return ascii(8, 11) === "M4A" || mimeInformado.startsWith("audio/") ? { classe: "áudio", mime: "audio/mp4", voz: false } : null;
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return { classe: "áudio", mime: "audio/aac", voz: false };
  if (ascii(0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { classe: "áudio", mime: "audio/mpeg", voz: false };
  return null;
}

/** Nome exibido ao cliente: sem caminho nem caracteres de controle, sempre terminando em .pdf. */
export function nomePdf(nome: string): string {
  const limpo = (nome.split(/[\\/]/).pop() ?? "").replace(/\p{C}/gu, "").replace(/\.pdf$/i, "").trim().slice(0, 100);
  return `${limpo || "documento"}.pdf`;
}
