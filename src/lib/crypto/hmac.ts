import "server-only";
import { createHmac } from "node:crypto";

/**
 * HMAC-SHA256 determinístico (com "pepper" secreto) para buscar/garantir
 * unicidade de CPF sem guardar o valor em claro.
 */
function carregarPepper(): string {
  const pepper = process.env.CPF_HASH_PEPPER;
  if (!pepper || pepper.length < 16) throw new Error("CPF_HASH_PEPPER ausente ou curto demais (mín. 16 caracteres).");
  return pepper;
}

export function hashCpf(cpfSomenteDigitos: string, pepper: string = carregarPepper()): string {
  return createHmac("sha256", pepper).update(cpfSomenteDigitos).digest("hex");
}
