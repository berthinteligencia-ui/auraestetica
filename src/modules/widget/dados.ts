import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { montarScript } from "./script";

/** clinicaId SEMPRE vem do perfil já validado. */
export type Widget = { script: string; usadoEm: string | null };

export async function lerWidget(clinicaId: string): Promise<Widget | null> {
  const { data, error } = await criarClienteAdmin().from("widget_acessos").select("token_cifrado, usado_em").eq("clinica_id", clinicaId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const chavePublica = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !chavePublica) throw new Error("NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY não definidas.");
  return { script: montarScript({ url, chavePublica, codigo: decifrar(data.token_cifrado as string) }), usadoEm: data.usado_em as string | null };
}

/** Um código por clínica: criar de novo invalida o anterior em todos os aparelhos. */
export async function criarAcesso(clinicaId: string): Promise<void> {
  const codigo = randomBytes(32).toString("hex");
  const { error } = await criarClienteAdmin()
    .from("widget_acessos")
    .upsert({ clinica_id: clinicaId, token_hash: createHash("sha256").update(codigo).digest("hex"), token_cifrado: cifrar(codigo), usado_em: null }, { onConflict: "clinica_id" });
  if (error) throw new Error(error.message);
}

export async function apagarAcesso(clinicaId: string): Promise<void> {
  const { error } = await criarClienteAdmin().from("widget_acessos").delete().eq("clinica_id", clinicaId);
  if (error) throw new Error(error.message);
}
