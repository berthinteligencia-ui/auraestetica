import "server-only";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import {
  ErroAutorizacaoGoogle,
  ErroGoogle,
  atualizarEvento,
  inserirEvento,
  listarEventos,
  removerEvento,
  renovarAcesso,
} from "./api";
import { calendariosDaClinica, lerConfigGoogle, lerCredenciais, marcarErroAutorizacao, type CalendarioMapeado } from "./dados";
import {
  decidirEntrada,
  eventoIdDoAgendamento,
  extrairContatos,
  montarEventoGoogle,
  normalizarEvento,
  type AgendamentoAtual,
  type DadosAgendamento,
  type EventoGoogle,
} from "./eventos";

export type ResultadoGoogle = {
  configurado: boolean;
  enviados: number;
  falhasEnvio: number;
  calendariosSincronizados: number;
  eventosProcessados: number;
  erros: string[];
};

const INTERVALO_SYNC_MS = 5 * 60_000; // reconciliação: no máx. a cada 5 min por agenda (sem push, ver README)
const MAX_PAGINAS = 20;

type Admin = ReturnType<typeof criarClienteAdmin>;
const msg = (e: unknown) => (e instanceof Error ? e.message : "erro desconhecido");

/** Um token de acesso por clínica por execução; autorização revogada marca a conexão (aparece no painel). */
function tokensPorClinica() {
  const cache = new Map<string, Promise<string | null>>();
  return (clinicaId: string): Promise<string | null> => {
    if (!cache.has(clinicaId)) {
      cache.set(
        clinicaId,
        (async () => {
          const cfg = await lerConfigGoogle(clinicaId);
          if (!cfg || cfg.status !== "conectado") return null;
          const app = await lerCredenciais(clinicaId);
          if (!app) return null;
          try {
            return await renovarAcesso(app, cfg.refreshToken);
          } catch (e) {
            if (e instanceof ErroAutorizacaoGoogle) {
              await marcarErroAutorizacao(clinicaId, "A autorização do Google expirou ou foi revogada. Conecte novamente.");
              return null;
            }
            throw e;
          }
        })(),
      );
    }
    return cache.get(clinicaId)!;
  };
}

// ---------------------------------------------------------------- saída (sistema -> Google)

async function enviarUm(admin: Admin, acesso: string, item: { agendamento_id: string; remover_de: string | null }): Promise<void> {
  const { data } = await admin.rpc("google_dados_agendamento", { p_agendamento: item.agendamento_id });
  const d = ((data ?? [])[0] ?? null) as (DadosAgendamento & { google_event_id: string | null; calendario_id: string | null }) | null;
  if (!d) return; // agendamento sumiu: nada a enviar

  const eventoId = d.google_event_id ?? eventoIdDoAgendamento(d.id);
  // profissional trocado: tira o evento da agenda antiga
  if (item.remover_de && item.remover_de !== d.calendario_id) await removerEvento(acesso, item.remover_de, eventoId);
  if (!d.calendario_id) return; // profissional sem agenda Google

  if (d.status === "cancelado") {
    if (d.google_event_id) await removerEvento(acesso, d.calendario_id, d.google_event_id);
    return;
  }
  const corpo = montarEventoGoogle(d);
  let r = d.google_event_id ? await atualizarEvento(acesso, d.calendario_id, d.google_event_id, corpo) : null;
  if (!r) {
    const ins = await inserirEvento(acesso, d.calendario_id, corpo);
    // 409: o id já existe (inclusive evento apagado antes) — o PUT com status "confirmed" o recria
    r = "existe" in ins ? await atualizarEvento(acesso, d.calendario_id, corpo.id, corpo) : ins;
  }
  if (!r) throw new ErroGoogle("Não foi possível criar o evento no Google.", 0);
  await admin.rpc("google_vincular_evento", { p_agendamento: d.id, p_event_id: r.id, p_etag: r.etag });
}

export async function enviarFila(admin: Admin, tokenDe: (c: string) => Promise<string | null>, limite = 20): Promise<{ enviados: number; falhas: number }> {
  const { data, error } = await admin.rpc("google_outbox_reservar", { p_limite: limite });
  if (error) throw new Error(`google_outbox_reservar: ${error.message}`);
  let enviados = 0;
  let falhas = 0;
  for (const it of (data ?? []) as { agendamento_id: string; clinica_id: string; remover_de: string | null }[]) {
    try {
      const acesso = await tokenDe(it.clinica_id);
      if (!acesso) throw new Error("Google não conectado");
      await enviarUm(admin, acesso, it);
      await admin.rpc("google_outbox_concluir", { p_agendamento: it.agendamento_id, p_ok: true });
      enviados += 1;
    } catch (e) {
      await admin.rpc("google_outbox_concluir", { p_agendamento: it.agendamento_id, p_ok: false, p_erro: msg(e) });
      falhas += 1;
    }
  }
  return { enviados, falhas };
}

// ---------------------------------------------------------------- entrada (Google -> sistema)

type Contexto = { clinicaId: string; profissionalId: string; fuso: string };

async function agendamentoDoEvento(admin: Admin, ctx: Contexto, ev: ReturnType<typeof normalizarEvento>): Promise<AgendamentoAtual> {
  const base = admin.from("agendamentos").select("id, status, inicio, fim, profissional_id").eq("clinica_id", ctx.clinicaId);
  const { data } = ev.agendamentoId ? await base.eq("id", ev.agendamentoId).maybeSingle() : await base.eq("google_event_id", ev.id).maybeSingle();
  const ag = data as (NonNullable<AgendamentoAtual> & { profissional_id: string }) | null;
  // evento de OUTRA agenda (ex.: o rastro da troca de profissional) não manda neste agendamento
  return ag && ag.profissional_id === ctx.profissionalId ? ag : null;
}

/** Aplica UM evento. Devolve true se foi ignorado por não ser suportado (conta no painel). */
export async function aplicarEvento(admin: Admin, ctx: Contexto, bruto: EventoGoogle, agora = new Date()): Promise<{ ignoradoNaoSuportado: boolean }> {
  const ev = normalizarEvento(bruto, ctx.fuso);
  const ag = await agendamentoDoEvento(admin, ctx, ev);
  const acao = decidirEntrada(ev, ag, agora);
  const base = { p_clinica: ctx.clinicaId, p_profissional: ctx.profissionalId, p_event_id: ev.id };

  switch (acao.tipo) {
    case "ignorar":
      return { ignoradoNaoSuportado: acao.motivo === "recorrente" || acao.motivo === "sem_horario" };
    case "remover_bloqueio":
      await admin.rpc("google_bloqueio_remover", { p_clinica: ctx.clinicaId, p_event_id: ev.id });
      await admin.rpc("google_pendencias_resolver_evento", { p_clinica: ctx.clinicaId, p_event_id: ev.id });
      return { ignoradoNaoSuportado: false };
    case "pendencia_excluido":
      await admin.rpc("google_pendencia_registrar", { ...base, p_tipo: "excluido_no_google", p_resumo: ev.resumo, p_inicio: ag ? ag.inicio : null, p_fim: ag ? ag.fim : null, p_cliente: null, p_agendamento: ag?.id ?? null });
      return { ignoradoNaoSuportado: false };
    case "remarcar": {
      // passa pelas MESMAS regras da agenda (conflito, antecedência, limite de remarcações)
      const { error } = await admin.rpc("agenda_remarcar", { p_clinica: ctx.clinicaId, p_id: ag!.id, p_novo_inicio: acao.inicio.toISOString(), p_profissional: null, p_sala: null, p_encaixe: false });
      if (error) {
        await admin.rpc("google_pendencia_registrar", { ...base, p_tipo: "conflito_horario", p_resumo: `${ev.resumo} — ${error.message}`, p_inicio: acao.inicio.toISOString(), p_fim: ev.fim?.toISOString() ?? null, p_cliente: null, p_agendamento: ag!.id });
      } else {
        await admin.rpc("google_vincular_evento", { p_agendamento: ag!.id, p_event_id: ev.id, p_etag: ev.etag });
      }
      return { ignoradoNaoSuportado: false };
    }
    case "bloquear": {
      const { error } = await admin.rpc("google_bloqueio_upsert", { p_clinica: ctx.clinicaId, p_profissional: ctx.profissionalId, p_event_id: ev.id, p_inicio: acao.inicio.toISOString(), p_fim: acao.fim.toISOString(), p_motivo: `Google Agenda: ${ev.resumo || "(sem título)"}` });
      if (error) throw new Error(error.message);
      // só vira pendência se parece um agendamento (tem telefone/e-mail); reunião/almoço apenas bloqueia
      const contatos = extrairContatos(ev.texto, ev.emails);
      if (contatos.telefones.length || contatos.emails.length) {
        const { data: cliente } = await admin.rpc("google_achar_cliente", { p_clinica: ctx.clinicaId, p_telefones: contatos.telefones, p_emails: contatos.emails });
        await admin.rpc("google_pendencia_registrar", { ...base, p_tipo: cliente ? "cliente_identificado" : "sem_cliente", p_resumo: ev.resumo, p_inicio: acao.inicio.toISOString(), p_fim: acao.fim.toISOString(), p_cliente: cliente ?? null, p_agendamento: null });
      }
      return { ignoradoNaoSuportado: false };
    }
  }
}

export async function sincronizarCalendario(admin: Admin, acesso: string, cal: CalendarioMapeado, ctx: Contexto): Promise<number> {
  let syncToken = cal.syncToken;
  let tentouCompleta = syncToken === null;
  // retoma de onde parou se a rodada anterior foi interrompida entre páginas (sincronização grande)
  let retomar = cal.pageToken;
  let processados = 0;
  let ignorados = cal.ignorados;
  if (!retomar) ignorados = 0;

  for (;;) {
    let pagina: string | null = retomar;
    retomar = null;
    let proximoToken: string | null = null;
    let expirou = false;
    for (let i = 0; i < MAX_PAGINAS; i++) {
      const r = await listarEventos(acesso, cal.calendarioId, { syncToken, pageToken: pagina });
      if (r.tokenExpirado) {
        expirou = true;
        break;
      }
      for (const ev of r.itens) {
        const { ignoradoNaoSuportado } = await aplicarEvento(admin, ctx, ev);
        processados += 1;
        if (ignoradoNaoSuportado) ignorados += 1;
      }
      pagina = r.proximaPagina;
      proximoToken = r.syncToken;
      if (!pagina) break;
      // guarda o ponto de retomada a cada página: uma agenda enorme converge ao longo de várias rodadas
      await admin.from("google_calendarios").update({ page_token: pagina, ignorados }).eq("id", cal.id);
    }
    if (expirou) {
      // 410 Gone: o token (ou a página retomada) venceu. Não é erro — recomeça do zero (uma vez só).
      if (tentouCompleta && !cal.pageToken) throw new ErroGoogle("O Google recusou a sincronização completa (410).", 410);
      syncToken = null;
      tentouCompleta = true;
      processados = 0;
      ignorados = 0;
      cal = { ...cal, pageToken: null };
      await admin.from("google_calendarios").update({ sync_token: null, page_token: null }).eq("id", cal.id);
      continue;
    }
    if (pagina) {
      // ainda há páginas: não avança o sync token; a próxima execução continua daqui (sem esperar o intervalo)
      await admin.from("google_calendarios").update({ page_token: pagina, ultimo_erro: null, ignorados }).eq("id", cal.id);
      return processados;
    }
    // o token só avança depois de TODAS as páginas aplicadas: uma queda no meio reprocessa (é idempotente)
    await admin.from("google_calendarios").update({ sync_token: proximoToken, page_token: null, ultima_sincronizacao_em: new Date().toISOString(), ultimo_erro: null, ignorados }).eq("id", cal.id);
    return processados;
  }
}

// ---------------------------------------------------------------- orquestração (chamada pelo cron)

export async function processarGoogle(): Promise<ResultadoGoogle> {
  const r: ResultadoGoogle = { configurado: false, enviados: 0, falhasEnvio: 0, calendariosSincronizados: 0, eventosProcessados: 0, erros: [] };
  const admin = criarClienteAdmin();
  const { data: conectadas, error } = await admin.from("google_config").select("clinica_id").eq("status", "conectado");
  if (error) throw new Error(error.message);
  // ninguém conectou o Google: o recurso está desligado — não é erro a cada execução do cron
  if (!conectadas?.length) return r;
  r.configurado = true;
  const tokenDe = tokensPorClinica();

  try {
    const f = await enviarFila(admin, tokenDe);
    r.enviados = f.enviados;
    r.falhasEnvio = f.falhas;
  } catch (e) {
    r.erros.push(`google/envio: ${msg(e)}`);
  }

  for (const { clinica_id: clinicaId } of conectadas as { clinica_id: string }[]) {
    try {
      const acesso = await tokenDe(clinicaId);
      if (!acesso) continue;
      const { data: clin } = await admin.from("clinicas").select("fuso_horario").eq("id", clinicaId).single();
      const fuso = (clin as { fuso_horario: string } | null)?.fuso_horario ?? "America/Sao_Paulo";
      for (const cal of await calendariosDaClinica(clinicaId)) {
        const ultima = cal.ultimaSincronizacaoEm ? new Date(cal.ultimaSincronizacaoEm).getTime() : 0;
        if (Date.now() - ultima < INTERVALO_SYNC_MS) continue;
        try {
          r.eventosProcessados += await sincronizarCalendario(admin, acesso, cal, { clinicaId, profissionalId: cal.profissionalId, fuso });
          r.calendariosSincronizados += 1;
        } catch (e) {
          if (e instanceof ErroAutorizacaoGoogle) {
            await marcarErroAutorizacao(clinicaId, "A autorização do Google expirou ou foi revogada. Conecte novamente.");
            break;
          }
          await admin.from("google_calendarios").update({ ultimo_erro: msg(e).slice(0, 300) }).eq("id", cal.id);
          r.erros.push(`google/sync: ${msg(e)}`);
        }
      }
    } catch (e) {
      r.erros.push(`google/clínica: ${msg(e)}`);
    }
  }
  return r;
}
