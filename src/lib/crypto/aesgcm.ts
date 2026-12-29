import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Criptografia de campos sensíveis (CPF, notas, tokens) com AES-256-GCM.
 * Formato armazenado: "v1:" + base64(iv[12] | authTag[16] | ciphertext)
 * O prefixo de versão permite rotacionar a chave/algoritmo no futuro.
 *
 * A chave vem de ENCRYPTION_KEY (32 bytes em base64) e NUNCA vai ao navegador.
 */
const VERSAO = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function carregarChave(): Buffer {
  const b64 = process.env.ENCRYPTION_KEY;
  if (!b64) throw new Error("ENCRYPTION_KEY não definida.");
  const chave = Buffer.from(b64, "base64");
  if (chave.length !== 32) throw new Error("ENCRYPTION_KEY deve ter 32 bytes (base64).");
  return chave;
}

export function cifrar(texto: string, chave: Buffer = carregarChave()): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", chave, iv);
  const dados = Buffer.concat([cipher.update(texto, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSAO}:${Buffer.concat([iv, tag, dados]).toString("base64")}`;
}

export function decifrar(valor: string, chave: Buffer = carregarChave()): string {
  const [versao, payload] = valor.split(":");
  if (versao !== VERSAO || !payload) throw new Error("Formato de dado cifrado desconhecido.");
  const bruto = Buffer.from(payload, "base64");
  if (bruto.length < IV_BYTES + TAG_BYTES) throw new Error("Dado cifrado inválido.");
  const iv = bruto.subarray(0, IV_BYTES);
  const tag = bruto.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const dados = bruto.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", chave, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(dados), decipher.final()]).toString("utf8");
}

/** Arquivos: iv[12] | authTag[16] | conteúdo cifrado, em binário. */
export function cifrarBytes(dados: Buffer, chave: Buffer = carregarChave()): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", chave, iv);
  const corpo = Buffer.concat([cipher.update(dados), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), corpo]);
}

export function decifrarBytes(bruto: Buffer, chave: Buffer = carregarChave()): Buffer {
  if (bruto.length < IV_BYTES + TAG_BYTES) throw new Error("Arquivo cifrado inválido.");
  const decipher = createDecipheriv("aes-256-gcm", chave, bruto.subarray(0, IV_BYTES));
  decipher.setAuthTag(bruto.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(bruto.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
}
