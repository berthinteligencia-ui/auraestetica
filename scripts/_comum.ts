import { existsSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

/** Carrega .env.local (Node 20.12+) e devolve um cliente com a service role. */
export function clienteAdmin() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chave) throw new Error("Defina NEXT_PUBLIC_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no .env.local");
  return createClient(url, chave, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function argumento(nome: string): string | undefined {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
