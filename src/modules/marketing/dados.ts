import "server-only";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import type { Contexto } from "./agentes";
import type { Conta } from "./instagram";
import { CONFIG_PADRAO, type Agente, type Analise, type ConfigMarketing } from "./tipos";

/** Acesso com service_role. clinicaId SEMPRE vem do perfil validado ou da linha reservada, nunca de input. */
export type AcessoInstagram = Conta & { token: string; expiraEm: string; erro: string | null };

export async function lerInstagram(clinicaId: string): Promise<AcessoInstagram | null> {
  const { data, error } = await criarClienteAdmin().from("marketing_instagram").select("ig_user_id, usuario, token_cifrado, expira_em, erro").eq("clinica_id", clinicaId).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? { id: data.ig_user_id, usuario: data.usuario, token: decifrar(data.token_cifrado), expiraEm: data.expira_em, erro: data.erro } : null;
}

export async function salvarInstagram(clinicaId: string, conta: Conta, token: string, expiraEm: Date): Promise<void> {
  const { error } = await criarClienteAdmin().from("marketing_instagram").upsert({ clinica_id: clinicaId, ig_user_id: conta.id, usuario: conta.usuario, token_cifrado: cifrar(token), expira_em: expiraEm.toISOString(), renovado_em: new Date().toISOString(), erro: null });
  if (error) throw new Error(error.message);
}

export async function marcarErroInstagram(clinicaId: string, erro: string): Promise<void> {
  await criarClienteAdmin().from("marketing_instagram").update({ erro: erro.slice(0, 300) }).eq("clinica_id", clinicaId);
}

export async function removerInstagram(clinicaId: string): Promise<void> {
  const { error } = await criarClienteAdmin().from("marketing_instagram").delete().eq("clinica_id", clinicaId);
  if (error) throw new Error(error.message);
}

export async function gastoDoMes(clinicaId: string): Promise<number> {
  const { data, error } = await criarClienteAdmin().rpc("marketing_gasto_mes", { p_clinica: clinicaId });
  if (error) throw new Error(error.message);
  return Number(data ?? 0);
}

export async function anotar(clinicaId: string, agente: Agente, texto: string, op: { post?: string; ok?: boolean } = {}): Promise<void> {
  const { error } = await criarClienteAdmin().from("marketing_atividades").insert({ clinica_id: clinicaId, agente, texto: texto.slice(0, 500), post_id: op.post ?? null, ok: op.ok ?? true });
  if (error) console.error("[marketing] atividade:", error.message.slice(0, 200));
}

/** Só cadastro público da clínica e o histórico dos posts: nada de clientes, conversas ou agenda. */
export async function montarContexto(clinicaId: string): Promise<Contexto & { fuso: string }> {
  const db = criarClienteAdmin();
  const [clinica, config, servicos, profissionais, recentes, analise] = await Promise.all([
    db.from("clinicas").select("nome, ramo, endereco, fuso_horario").eq("id", clinicaId).single(),
    db.from("marketing_config").select("automatico, publico, tom, objetivos, evitar, assinatura, posts_semana, gerar_midia, limite_mensal_usd").eq("clinica_id", clinicaId).maybeSingle(),
    db.from("servicos").select("nome, descricao").eq("clinica_id", clinicaId).eq("ativo", true).order("nome").limit(60),
    db.from("profissionais").select("nome, especialidade").eq("clinica_id", clinicaId).eq("ativo", true).order("nome").limit(40),
    db.from("marketing_posts").select("tema, formato, status, publicado_em, metricas").eq("clinica_id", clinicaId).neq("status", "descartado").order("created_at", { ascending: false }).limit(20),
    db.from("marketing_pedidos").select("resultado").eq("clinica_id", clinicaId).eq("tipo", "analise").eq("status", "feito").not("resultado->resumo", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const erro = [clinica, config, servicos, profissionais, recentes, analise].find((r) => r.error)?.error;
  if (erro) throw new Error(erro.message);
  const cidade = (clinica.data!.endereco as { cidade?: unknown } | null)?.cidade;
  return {
    clinica: { nome: clinica.data!.nome, ramo: clinica.data!.ramo, cidade: typeof cidade === "string" ? cidade : null },
    config: (config.data as ConfigMarketing | null) ?? CONFIG_PADRAO, // a equipe trabalha mesmo antes de a pessoa configurar
    servicos: servicos.data ?? [],
    profissionais: profissionais.data ?? [],
    recentes: (recentes.data ?? []) as Contexto["recentes"],
    analise: (analise.data?.resultado ?? null) as Analise | null,
    fuso: clinica.data!.fuso_horario,
  };
}
