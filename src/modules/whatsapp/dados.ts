import "server-only";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import type { StatusWhatsapp } from "./utils";

/**
 * whatsapp_config via service_role (sem acesso pelo navegador).
 * TODA função recebe o clinicaId do PERFIL já validado — nunca de input do usuário.
 */
export type ConfigWhatsapp = { pareado: boolean; status: StatusWhatsapp; numero: string | null; nomePerfil: string | null };

export async function lerConfig(clinicaId: string): Promise<ConfigWhatsapp | null> {
  const { data, error } = await criarClienteAdmin().from("whatsapp_config").select("pareado, status, numero, nome_perfil").eq("clinica_id", clinicaId).maybeSingle();
  if (error) throw new Error(error.message);
  return data && { pareado: data.pareado, status: data.status, numero: data.numero, nomePerfil: data.nome_perfil };
}

export async function gravarSituacao(clinicaId: string, s: { status: StatusWhatsapp; pareado?: boolean; numero?: string | null; nomePerfil?: string | null }) {
  const { error } = await criarClienteAdmin()
    .from("whatsapp_config")
    .upsert({
      clinica_id: clinicaId,
      status: s.status,
      ...(s.pareado !== undefined ? { pareado: s.pareado } : {}),
      ...(s.numero !== undefined ? { numero: s.numero } : {}),
      ...(s.nomePerfil !== undefined ? { nome_perfil: s.nomePerfil } : {}),
    });
  if (error) throw new Error(error.message);
}

/** Clínicas com aparelho já pareado: reconectadas quando o servidor inicia. */
export async function clinicasPareadas(): Promise<string[]> {
  const { data, error } = await criarClienteAdmin().from("whatsapp_config").select("clinica_id").eq("pareado", true);
  if (error) throw new Error(error.message);
  return (data ?? []).map((l) => l.clinica_id as string);
}
