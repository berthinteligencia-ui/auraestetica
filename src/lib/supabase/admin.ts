import "server-only";
import { createClient } from "@supabase/supabase-js";

/**
 * Cliente com a service role: IGNORA a RLS. Use apenas em código de servidor e
 * somente depois de validar o papel do usuário (ex.: convite exige admin).
 */
export function criarClienteAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chave) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY não definidas.");
  return createClient(url, chave, { auth: { persistSession: false, autoRefreshToken: false } });
}
