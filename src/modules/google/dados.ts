import "server-only";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import type { CredenciaisGoogle } from "./api";

/**
 * Acesso às tabelas google_* via service_role (sem acesso para o navegador).
 * clinicaId SEMPRE vem do perfil já validado ou da própria linha — nunca de input.
 */
export type ConfigGoogle = {
  clinicaId: string;
  refreshToken: string;
  email: string | null;
  status: "conectado" | "erro_autorizacao";
  erro: string | null;
};

export type CalendarioMapeado = {
  id: string;
  clinicaId: string;
  profissionalId: string;
  calendarioId: string;
  calendarioNome: string | null;
  syncToken: string | null;
  pageToken: string | null;
  ultimaSincronizacaoEm: string | null;
  ultimoErro: string | null;
  ignorados: number;
};

/** Credenciais salvas na tela; sem elas, valem as do servidor (.env). null = ainda não configurado. */
export async function lerCredenciais(clinicaId: string): Promise<CredenciaisGoogle | null> {
  const { data, error } = await criarClienteAdmin().from("google_app").select("client_id, client_secret_cifrado").eq("clinica_id", clinicaId).maybeSingle();
  if (data) return { clientId: data.client_id, clientSecret: decifrar(data.client_secret_cifrado) };
  // tabela ausente (antes da migration 0028) = não configurado; queda do banco não pode parecer falta de credencial
  if (error && !/schema cache|does not exist/i.test(error.message)) throw new Error(error.message);
  const [clientId, clientSecret] = [process.env.GOOGLE_CLIENT_ID?.trim(), process.env.GOOGLE_CLIENT_SECRET?.trim()];
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export async function salvarCredenciais(clinicaId: string, app: CredenciaisGoogle): Promise<void> {
  const { error } = await criarClienteAdmin().from("google_app").upsert({ clinica_id: clinicaId, client_id: app.clientId, client_secret_cifrado: cifrar(app.clientSecret) }, { onConflict: "clinica_id" });
  if (error) throw new Error(error.message);
}

export async function lerConfigGoogle(clinicaId: string): Promise<ConfigGoogle | null> {
  const { data, error } = await criarClienteAdmin().from("google_config").select("clinica_id, refresh_token_cifrado, email_google, status, erro").eq("clinica_id", clinicaId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return { clinicaId: data.clinica_id, refreshToken: decifrar(data.refresh_token_cifrado), email: data.email_google, status: data.status, erro: data.erro };
}

export async function salvarConfigGoogle(clinicaId: string, refreshToken: string, email: string | null, usuarioId: string): Promise<void> {
  const { error } = await criarClienteAdmin()
    .from("google_config")
    .upsert({ clinica_id: clinicaId, refresh_token_cifrado: cifrar(refreshToken), email_google: email, status: "conectado", erro: null, conectado_por: usuarioId }, { onConflict: "clinica_id" });
  if (error) throw new Error(error.message);
}

export async function marcarErroAutorizacao(clinicaId: string, mensagem: string): Promise<void> {
  await criarClienteAdmin().from("google_config").update({ status: "erro_autorizacao", erro: mensagem.slice(0, 300) }).eq("clinica_id", clinicaId);
}

export async function removerConfigGoogle(clinicaId: string): Promise<void> {
  const admin = criarClienteAdmin();
  await admin.rpc("google_limpar_bloqueios", { p_clinica: clinicaId, p_profissional: null }); // sem sincronização, os bloqueios do Google ficariam para sempre
  await admin.from("google_calendarios").delete().eq("clinica_id", clinicaId);
  await admin.from("google_outbox").delete().eq("clinica_id", clinicaId);
  await admin.from("google_config").delete().eq("clinica_id", clinicaId);
}

type LinhaCal = {
  id: string; clinica_id: string; profissional_id: string; calendario_id: string; calendario_nome: string | null;
  sync_token: string | null; page_token: string | null; ultima_sincronizacao_em: string | null; ultimo_erro: string | null; ignorados: number;
};
const mapCal = (l: LinhaCal): CalendarioMapeado => ({
  id: l.id, clinicaId: l.clinica_id, profissionalId: l.profissional_id, calendarioId: l.calendario_id, calendarioNome: l.calendario_nome,
  syncToken: l.sync_token, pageToken: l.page_token, ultimaSincronizacaoEm: l.ultima_sincronizacao_em, ultimoErro: l.ultimo_erro, ignorados: l.ignorados,
});
const COLS_CAL = "id, clinica_id, profissional_id, calendario_id, calendario_nome, sync_token, page_token, ultima_sincronizacao_em, ultimo_erro, ignorados";

export async function calendariosDaClinica(clinicaId: string): Promise<CalendarioMapeado[]> {
  const { data, error } = await criarClienteAdmin().from("google_calendarios").select(COLS_CAL).eq("clinica_id", clinicaId);
  if (error) throw new Error(error.message);
  return ((data ?? []) as LinhaCal[]).map(mapCal);
}

export async function mapearCalendarioProfissional(clinicaId: string, profissionalId: string, calendarioId: string, nome: string | null): Promise<void> {
  const admin = criarClienteAdmin();
  // trocar a agenda zera os tokens (a nova começa do zero) e tira os bloqueios da antiga
  await admin.rpc("google_limpar_bloqueios", { p_clinica: clinicaId, p_profissional: profissionalId });
  const { error } = await admin
    .from("google_calendarios")
    .upsert({ clinica_id: clinicaId, profissional_id: profissionalId, calendario_id: calendarioId, calendario_nome: nome, sync_token: null, page_token: null, ultima_sincronizacao_em: null, ultimo_erro: null, ignorados: 0 }, { onConflict: "profissional_id" });
  if (error) throw new Error(error.code === "23505" ? "Essa agenda do Google já está ligada a outro profissional." : error.message);
  await admin.rpc("google_enfileirar_futuros", { p_clinica: clinicaId, p_profissional: profissionalId });
}

export async function desmapearProfissional(clinicaId: string, profissionalId: string): Promise<void> {
  const admin = criarClienteAdmin();
  await admin.rpc("google_limpar_bloqueios", { p_clinica: clinicaId, p_profissional: profissionalId });
  await admin.from("google_calendarios").delete().eq("clinica_id", clinicaId).eq("profissional_id", profissionalId);
}
