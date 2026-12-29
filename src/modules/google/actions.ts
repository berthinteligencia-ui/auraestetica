"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { criarClienteServidor } from "@/lib/supabase/server";
import { partesLocais } from "@/modules/agenda/tempo";
import { ErroAutorizacaoGoogle, ErroGoogle, listarCalendarios, renovarAcesso, revogar, testarCredenciais } from "./api";
import { calendariosDaClinica, desmapearProfissional, lerConfigGoogle, lerCredenciais, mapearCalendarioProfissional, marcarErroAutorizacao, removerConfigGoogle, salvarCredenciais } from "./dados";
import { processarGoogle } from "./sync";

const PAGINA = "/configuracoes/google";
const volta = (q: string) => redirect(`${PAGINA}?${q}`);
const erro = (m: string) => volta(`erro=${encodeURIComponent(m)}`);

const credenciais = z.object({
  client_id: z.string().trim().max(200).regex(/^[\w-]+\.apps\.googleusercontent\.com$/, "O ID termina em .apps.googleusercontent.com. Copie de novo."),
  client_secret: z.string().trim().regex(/^[\x21-\x7e]{10,200}$/, "Esta chave não parece completa. Copie de novo, sem espaços."),
});

/** Testa o ID e a chave no Google e só então guarda. A chave nunca volta para o navegador. */
export async function salvarCredenciaisGoogle(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = { client_id: String(fd.get("client_id") ?? "").trim() };
  const lido = credenciais.safeParse({ client_id: valores.client_id, client_secret: String(fd.get("client_secret") ?? "") });
  if (!lido.success) return { erros: errosDoZod(lido.error), valores };
  const app = { clientId: lido.data.client_id, clientSecret: lido.data.client_secret };
  try {
    const anterior = await lerCredenciais(perfil.clinicaId);
    await testarCredenciais(app);
    await salvarCredenciais(perfil.clinicaId, app);
    // a autorização pertence ao aplicativo antigo: com outro ID ela deixa de valer
    if (anterior && anterior.clientId !== app.clientId) await marcarErroAutorizacao(perfil.clinicaId, "O aplicativo do Google foi trocado. Conecte novamente.");
  } catch (e) {
    if (e instanceof ErroGoogle) return { erro: e.message, valores };
    const m = e instanceof Error ? e.message : "";
    if (/schema cache|does not exist/i.test(m)) return { erro: "Falta uma atualização do banco de dados: rode no Supabase o arquivo atualizar-0028-e-0029.sql e tente de novo.", valores };
    console.error("[google] credenciais:", m.slice(0, 200));
    return { erro: "Não foi possível salvar. Tente novamente.", valores };
  }
  revalidatePath(PAGINA);
  redirect(`${PAGINA}?credenciais=1`);
}

export async function mapearCalendario(profissionalId: string, fd: FormData): Promise<void> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!z.uuid().safeParse(profissionalId).success) erro("Profissional inválido.");
  const calendario = String(fd.get("calendario") ?? "");

  // o profissional precisa ser da clínica do perfil (a RLS do cliente comum garante)
  const supabase = await criarClienteServidor();
  const { data: prof } = await supabase.from("profissionais").select("id").eq("id", profissionalId).maybeSingle();
  if (!prof) erro("Profissional não encontrado.");

  if (calendario === "") {
    await desmapearProfissional(perfil.clinicaId, profissionalId);
    revalidatePath(PAGINA);
    volta("salvo=1");
  }
  const cfg = await lerConfigGoogle(perfil.clinicaId);
  const app = await lerCredenciais(perfil.clinicaId);
  if (!cfg || cfg.status !== "conectado" || !app) erro("Conecte a conta do Google primeiro.");
  try {
    // só aceita agendas que a conta realmente enxerga e pode editar (nunca confia no valor do formulário)
    const lista = await listarCalendarios(await renovarAcesso(app!, cfg!.refreshToken));
    const escolhida = lista.find((c) => c.id === calendario);
    if (!escolhida) erro("Essa agenda não está disponível na conta conectada.");
    if (!escolhida!.podeEscrever) erro("A conta não tem permissão para editar essa agenda.");
    await mapearCalendarioProfissional(perfil.clinicaId, profissionalId, escolhida!.id, escolhida!.nome);
  } catch (e) {
    if (e instanceof ErroAutorizacaoGoogle) {
      await marcarErroAutorizacao(perfil.clinicaId, "A autorização do Google expirou ou foi revogada. Conecte novamente.");
      erro("A autorização do Google expirou. Conecte novamente.");
    }
    if (e && typeof e === "object" && "digest" in e) throw e; // redirect() interno
    erro(e instanceof Error ? e.message : "Não foi possível salvar.");
  }
  revalidatePath(PAGINA);
  volta("salvo=1");
}

export async function sincronizarGoogleAgora(): Promise<void> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  // zera o intervalo mínimo das agendas desta clínica para forçar uma rodada agora
  await criarClienteAdmin().from("google_calendarios").update({ ultima_sincronizacao_em: null }).eq("clinica_id", perfil.clinicaId);
  // processarGoogle() roda para todas as clínicas: os números dele não são desta clínica, então não os exibimos
  await processarGoogle();
  revalidatePath(PAGINA);
  const comErro = (await calendariosDaClinica(perfil.clinicaId)).some((c) => c.ultimoErro);
  if (comErro) erro("A sincronização encontrou problemas; veja o detalhe em cada profissional.");
  volta("sincronizado=1");
}

export async function desconectarGoogle(): Promise<void> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const cfg = await lerConfigGoogle(perfil.clinicaId).catch(() => null);
  if (cfg) await revogar(cfg.refreshToken); // melhor esforço: o Google deixa de aceitar o token
  await removerConfigGoogle(perfil.clinicaId);
  revalidatePath(PAGINA);
  volta("desconectado=1");
}

export async function resolverPendenciaGoogle(id: string): Promise<void> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!z.uuid().safeParse(id).success) redirect("/agenda/google");
  const { error } = await (await criarClienteServidor()).rpc("resolver_pendencia_google", { p_id: id });
  revalidatePath("/agenda/google");
  if (error) redirect(`/agenda/google?erro=${encodeURIComponent(mensagemErroBanco(error))}`);
  redirect("/agenda/google?salvo=1");
}

/**
 * Evento de fora identificado: o horário está bloqueado por causa dele (e o bloqueio vale até para encaixe).
 * Libera o bloqueio, encerra a pendência e abre o agendamento já preenchido.
 */
export async function liberarEAgendar(pendenciaId: string): Promise<void> {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!z.uuid().safeParse(pendenciaId).success) redirect("/agenda/google");
  const supabase = await criarClienteServidor();
  const { data: p } = await supabase.from("google_pendencias").select("id, google_event_id, cliente_id, profissional_id, inicio, tipo").eq("id", pendenciaId).is("resolvida_em", null).maybeSingle();
  if (!p || !["sem_cliente", "cliente_identificado"].includes(p.tipo)) redirect("/agenda/google?erro=" + encodeURIComponent("Pendência não encontrada."));
  // clinicaId do PERFIL (nunca da pendência/URL)
  await criarClienteAdmin().rpc("google_bloqueio_remover", { p_clinica: perfil.clinicaId, p_event_id: p!.google_event_id });
  const { error } = await supabase.rpc("resolver_pendencia_google", { p_id: pendenciaId });
  revalidatePath("/agenda/google");
  if (error) redirect(`/agenda/google?erro=${encodeURIComponent(mensagemErroBanco(error))}`);
  const q = new URLSearchParams();
  if (p!.cliente_id) q.set("cliente", p!.cliente_id);
  if (p!.profissional_id) q.set("profissional", p!.profissional_id);
  if (p!.inicio) {
    const { data, hhmm } = partesLocais(p!.inicio, perfil.fusoHorario);
    q.set("data", data);
    q.set("hora", hhmm);
  }
  redirect(`/agenda/novo?${q}`);
}
