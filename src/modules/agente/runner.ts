import "server-only";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { partesLocais } from "@/modules/agenda/tempo";
import { processarAlertas } from "@/modules/alertas/runner";
import { comEtiqueta } from "@/modules/conversas/etiqueta";
import { enviarTexto, enviarTextoComEspera, mostrarDigitando } from "@/modules/whatsapp/conexao";
import { ErroAgente, gerarResposta, type RespostaAgente } from "./agente";
import { iaDaClinica } from "./dados";
import { ErroIa } from "./ia";
import type { Turno } from "./provedores/tipos";
import { dividirMensagens, tempoDigitando } from "./ritmo";
import { consultasDoCliente } from "./ferramentas";
import { contextoDaConversa, instrucaoAprovados, instrucaoDaEquipe, promptDaClinica, type ConfigAgente, type DadosClinica, type HorarioAprovado, type ServicoCatalogo } from "./prompt";

type Reserva = { conversa_id: string; clinica_id: string; cliente_id: string; reserva: string; versao: number; tentativas: number; respostas_hoje: number; limite_diario: number };

const TEXTO_TRANSFERENCIA = "Vou chamar alguém da equipe para continuar com você, tá bom?\n\nAssim que possível respondemos por aqui.";
const MAX_HISTORICO = 30;
const MAX_TENTATIVAS = 3;
/** Envia já os avisos da fila, sem esperar a rotina de cada minuto (que cobre uma falha aqui). */
const avisarEquipe = () => void processarAlertas().catch((e) => console.error("[alertas]", e instanceof Error ? e.message.slice(0, 200) : "erro"));
const esperar = (ms: number) => new Promise((f) => setTimeout(f, ms));

function ok<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

/** Reconstrói a conversa para o modelo só com o texto guardado; mensagens do cliente levam data e hora. */
export function montarHistorico(msgs: { autor: string; texto: string; created_at: string }[], fuso: string, daEquipe = false): Turno[] {
  const h = msgs.map((m): Turno => {
    if (m.autor !== "cliente") return { role: "assistant", content: m.texto };
    const p = partesLocais(m.created_at, fuso);
    return { role: "user", content: `[${p.data} ${p.hhmm}] ${m.texto}` };
  });
  // quem fala por último é a equipe (a resposta vai no contexto, não aqui, onde o cliente também escreve)
  if (daEquipe) h.push({ role: "user", content: "[sistema] A equipe respondeu. Siga a seção Resposta da equipe." });
  while (h.at(-1)?.role === "assistant") h.pop(); // e terminar nele
  const primeiro = h.findIndex((m) => m.role === "user"); // a API exige começar pelo usuário
  return primeiro < 0 ? [] : h.slice(primeiro);
}

type RespostaEquipe = { texto: string; nome: string; telefone: string | null };

/** Resposta da equipe esperando ser repassada. Antes da migration 0025 a coluna não existe: não há resposta. */
async function lerRespostaDaEquipe(conversaId: string): Promise<RespostaEquipe | null> {
  const { data, error } = await criarClienteAdmin().from("conversas").select("equipe_resposta_cifrada, alerta_numeros(nome, telefone_e164)").eq("id", conversaId).single();
  const l = data as unknown as { equipe_resposta_cifrada?: string | null; alerta_numeros?: { nome: string; telefone_e164: string } | null } | null;
  if (error || !l?.equipe_resposta_cifrada) return null;
  return { texto: decifrar(l.equipe_resposta_cifrada), nome: l.alerta_numeros?.nome ?? "", telefone: l.alerta_numeros?.telefone_e164 ?? null };
}

/** Horários que a equipe liberou e o cliente ainda não aceitou. Antes da migration 0027 a coluna não existe. */
async function lerAprovados(conversaId: string): Promise<HorarioAprovado[]> {
  const { data, error } = await criarClienteAdmin().from("conversas").select("horarios_aprovados").eq("id", conversaId).single();
  const lista = (data as unknown as { horarios_aprovados?: HorarioAprovado[] | null } | null)?.horarios_aprovados;
  if (error || !lista) return [];
  // o número da opção é a posição na lista: se uma já passou, o banco recusa só ela
  return lista.some((o) => Date.parse(o.inicio) > Date.now()) ? lista : [];
}

/** O cliente não recebeu a proposta: um "sim" dele não pode valer por ela. */
const descartarAprovados = (conversaId: string) => criarClienteAdmin().from("conversas").update({ horarios_aprovados: null }).eq("id", conversaId);

/** Falha técnica também ocupa o motivo, mas não é um pedido do cliente. */
const ehPedido = (motivo: string) => /^(Tratamento|Descrição): /.test(motivo);

/** O assistente segue na conversa enquanto a equipe não responde ao pedido. */
export function instrucaoPendente(motivo: string): string {
  return `# Pedido aguardando a equipe
A equipe já foi avisada deste pedido e ainda não respondeu:
"""
${motivo}
"""
Continue atendendo o cliente normalmente. Não use transferir_para_equipe de novo para o mesmo pedido, só se surgir algo novo. Não prometa o que a equipe ainda não respondeu.`;
}

/** Vai no aviso da equipe: diz o que houve e, se ela tinha respondido, que o cliente não recebeu. */
export function motivoDaFalha(e: unknown, daEquipe: boolean): string {
  const causa = e instanceof ErroIa ? e.message : "O assistente teve um problema técnico.";
  return daEquipe ? `Sua resposta chegou, mas NÃO foi enviada ao cliente. ${causa} Responda ao cliente pela tela de Conversas.` : causa;
}

async function pensar(r: Reserva, equipe: RespostaEquipe | null, pendente: string | null): Promise<RespostaAgente> {
  const ia = await iaDaClinica(r.clinica_id);
  if (!ia) throw new ErroAgente("sem chave da IA");
  const db = criarClienteAdmin();
  const [cfg, clinica, servicos, cliente, msgs, consultas, aprovados] = await Promise.all([
    db.from("config_agente").select("*").eq("clinica_id", r.clinica_id).single().then(ok), // "*": funciona também antes da migration 0034
    db.from("clinicas").select("nome, telefone, ramo, endereco, fuso_horario").eq("id", r.clinica_id).single().then(ok),
    db.from("servicos").select("id, nome, descricao, duracao_min, preco_centavos, exige_sinal, orientacoes_preparo, servico_profissionais(profissionais(id, nome, especialidade, ativo))").eq("clinica_id", r.clinica_id).eq("ativo", true).order("nome").order("id").limit(100).then(ok),
    db.from("clientes").select("nome").eq("id", r.cliente_id).eq("clinica_id", r.clinica_id).single().then(ok),
    db.from("mensagens").select("autor, texto_cifrado, created_at").eq("conversa_id", r.conversa_id).neq("status", "falhou").order("created_at", { ascending: false }).limit(MAX_HISTORICO).then(ok),
    consultasDoCliente(r.clinica_id, r.cliente_id),
    equipe ? [] : lerAprovados(r.conversa_id),
  ]);
  const c = clinica as unknown as Omit<DadosClinica, "fuso"> & { fuso_horario: string };
  const fuso = c.fuso_horario;
  type LinhaServico = Omit<ServicoCatalogo, "profissionais"> & { servico_profissionais: { profissionais: { id: string; nome: string; especialidade: string | null; ativo: boolean } | null }[] };
  const catalogo: ServicoCatalogo[] = ((servicos ?? []) as unknown as LinhaServico[]).map(({ servico_profissionais, ...s }) => ({
    ...s,
    // ordem fixa: o texto precisa sair idêntico para o cache funcionar
    profissionais: servico_profissionais.flatMap((x) => (x.profissionais?.ativo ? [x.profissionais] : [])).sort((a, b) => a.id.localeCompare(b.id)),
  }));
  const config = cfg as unknown as ConfigAgente;
  const historico = montarHistorico(
    ((msgs ?? []) as { autor: string; texto_cifrado: string; created_at: string }[]).reverse().map((m) => ({ autor: m.autor, texto: decifrar(m.texto_cifrado), created_at: m.created_at })).filter((m) => m.texto), // apagada fica sem texto
    fuso,
    Boolean(equipe),
  );
  const contexto = contextoDaConversa(new Date(), fuso, { nome: (cliente as { nome: string }).nome }, consultas);
  const extras = equipe
    ? [instrucaoDaEquipe(equipe.nome, equipe.texto, pendente)]
    : [pendente && ehPedido(pendente) && instrucaoPendente(pendente), aprovados.length > 0 && instrucaoAprovados(aprovados, catalogo, fuso)];
  return gerarResposta({
    estavel: promptDaClinica(config, { ...c, fuso }, catalogo),
    variavel: [contexto, ...extras].filter(Boolean).join("\n\n"),
    historico,
    ctx: { clinicaId: r.clinica_id, clienteId: r.cliente_id, conversaId: r.conversa_id, fuso, podeAgendar: config.pode_agendar || Boolean(equipe), equipe: Boolean(equipe), aprovados: aprovados.length > 0 },
  }, ia);
}

/** true = respondeu; false = a resposta ficou velha (chegou mensagem nova ou a equipe assumiu). */
async function atender(r: Reserva): Promise<boolean> {
  const db = criarClienteAdmin();
  const { jid, motivo_transbordo, clientes } = ok(await db.from("conversas").select("jid, motivo_transbordo, clientes(telefone_e164)").eq("id", r.conversa_id).single()) as unknown as { jid: string | null; motivo_transbordo: string | null; clientes: { telefone_e164: string } };
  const equipe = await lerRespostaDaEquipe(r.conversa_id);
  // a mensagem da equipe pode ser só uma dúvida: o cliente não deve ver "digitando" à toa
  const digitando = equipe ? null : mostrarDigitando(r.clinica_id, jid);
  try {
    return await responder(r, jid ?? clientes.telefone_e164, motivo_transbordo, equipe);
  } finally {
    digitando?.parar();
  }
}

async function responder(r: Reserva, destino: string, pendente: string | null, equipe: RespostaEquipe | null): Promise<boolean> {
  const db = criarClienteAdmin();
  const inicio = Date.now();
  let resp: RespostaAgente;
  let falhou = false; // a resposta é só o "vou chamar a equipe", sem IA
  if (!equipe && Number(r.respostas_hoje) >= r.limite_diario) {
    falhou = true;
    resp = { texto: TEXTO_TRANSFERENCIA, transferir: "Limite diário de respostas do assistente atingido nesta conversa." };
  } else if (r.tentativas > MAX_TENTATIVAS) {
    falhou = true;
    resp = { texto: TEXTO_TRANSFERENCIA, transferir: "O assistente não conseguiu concluir a resposta." };
  } else {
    try {
      resp = await pensar(r, equipe, pendente);
    } catch (e) {
      // sem conteúdo da conversa no log
      console.error("[agente] sem resposta:", e instanceof Error ? `${e.name}: ${e.message.slice(0, 200)}` : "erro");
      falhou = true;
      resp = { texto: TEXTO_TRANSFERENCIA, transferir: motivoDaFalha(e, Boolean(equipe)) };
    }
  }

  // a equipe já foi chamada: não repete o mesmo aviso ao cliente a cada mensagem. Mantém o pedido original
  if (falhou && pendente && !equipe) {
    ok(await db.rpc("conversa_transferir", { p_conversa: r.conversa_id, p_motivo: pendente }));
    return true;
  }

  // não deu para concluir o que a equipe pediu: quem precisa saber é ela, não o cliente (o motivo vira um novo aviso)
  if (equipe && resp.paraEquipe) return responderEquipe(r, equipe, resp.paraEquipe);
  if (equipe && resp.transferir) {
    await descartarAprovados(r.conversa_id);
    // limpa antes: o mesmo motivo duas vezes seguidas também precisa gerar aviso
    ok(await db.from("conversas").update({ motivo_transbordo: null }).eq("id", r.conversa_id));
    ok(await db.rpc("conversa_transferir", { p_conversa: r.conversa_id, p_motivo: resp.transferir }));
    avisarEquipe();
    return true;
  }
  const partes = dividirMensagens(resp.texto);
  // o tempo que a IA levou pensando já conta como digitação. A espera vem antes de liberar: se o cliente
  // escrever mais nesse meio-tempo, ou a equipe assumir, a resposta é descartada
  await esperar(Math.max(0, tempoDigitando(partes[0] ?? "", true) - (Date.now() - inicio)));

  const mensagemId = ok(await db.rpc("conversa_bot_liberar", { p_conversa: r.conversa_id, p_reserva: r.reserva, p_versao: r.versao, p_texto_cifrado: cifrar(resp.texto), p_motivo: resp.transferir })) as string | null;
  if (!mensagemId) return false;
  if (equipe) ok(await db.from("conversas").update({ equipe_resposta_cifrada: null, equipe_numero_id: null, motivo_transbordo: null, nao_lidas: 0 }).eq("id", r.conversa_id));

  try {
    const { nome } = ok(await db.from("config_agente").select("nome").eq("clinica_id", r.clinica_id).single()) as { nome: string };
    // o cliente sabe que fala com um assistente virtual na primeira resposta do dia; depois, só o nome
    const curto = nome.replace(/[\s,(-]*assistente virtual\)?\s*$/i, ""); // o nome pode ter sido cadastrado já com isso
    const etiqueta = !curto ? nome : Number(r.respostas_hoje) === 0 ? `${curto} (assistente virtual)` : curto;
    const ids: string[] = [];
    for (const [i, parte] of partes.entries()) {
      if (i > 0) await esperar(tempoDigitando(parte, false));
      const enviado = await enviarTextoComEspera(r.clinica_id, destino, i === 0 ? comEtiqueta(etiqueta, parte) : parte);
      if (enviado) ids.push(enviado);
    }
    await db.rpc("mensagem_anotar", { p_id: mensagemId, p_extras: ids.slice(1) }); // sem a migration 0024, segue sem os outros ids
    ok(await db.rpc("mensagem_marcar", { p_id: mensagemId, p_ok: true, p_provedor_id: ids[0] ?? null }));
    if (equipe?.telefone) await enviarTexto(r.clinica_id, equipe.telefone, `✅ *Enviado ao cliente:*\n\n${resp.texto}`).catch(() => {}); // o cliente já recebeu
  } catch (e) {
    if (equipe) await descartarAprovados(r.conversa_id);
    await db.rpc("mensagem_marcar", { p_id: mensagemId, p_ok: false, p_erro: e instanceof Error ? e.message : "falha no envio" });
    await db.rpc("conversa_transferir", { p_conversa: r.conversa_id, p_motivo: (!equipe && (resp.transferir ?? pendente)) || "A resposta do assistente não foi entregue." }); // o pedido do cliente não pode se perder
  }
  avisarEquipe(); // logo depois da mensagem ao cliente
  return true;
}

/** Dúvida da equipe: responde a ela e deixa o pedido do cliente como estava, aguardando. */
async function responderEquipe(r: Reserva, equipe: RespostaEquipe, texto: string): Promise<boolean> {
  const db = criarClienteAdmin();
  const limpar = { equipe_resposta_cifrada: null, equipe_numero_id: null, bot_reserva: null, bot_reservado_em: null };
  // a reserva some se a equipe escreveu de novo: a mensagem mais nova tem a própria vez
  const { count, error } = await db.from("conversas").update({ ...limpar, bot_pendente_em: null, bot_tentativas: 0 }, { count: "exact" }).eq("id", r.conversa_id).eq("bot_reserva", r.reserva).eq("versao", r.versao);
  if (error) throw new Error(error.message);
  if (!count) {
    // o cliente escreveu nesse meio-tempo: a pergunta dele continua na fila
    const outra = await db.from("conversas").update(limpar, { count: "exact" }).eq("id", r.conversa_id).eq("bot_reserva", r.reserva);
    if (outra.error) throw new Error(outra.error.message);
    if (!outra.count) return true;
  }
  if (equipe.telefone) await enviarTextoComEspera(r.clinica_id, equipe.telefone, texto);
  return true;
}

async function reservar(conversaId: string | null, limite: number): Promise<Reserva[]> {
  return (ok(await criarClienteAdmin().rpc("conversa_bot_reservar", { p_conversa: conversaId, p_limite: limite })) ?? []) as Reserva[];
}

/** Responde uma conversa. Se chegar mensagem nova enquanto a IA pensa, descarta e refaz com tudo. */
export async function processarConversa(conversaId: string): Promise<void> {
  for (let i = 0; i < MAX_TENTATIVAS; i++) {
    const [r] = await reservar(conversaId, 1);
    if (!r || (await atender(r))) return;
    await esperar(5_500); // espera o cliente terminar de escrever
  }
}

/** Rotina de cada minuto: conversas que ficaram na fila (servidor reiniciou, por exemplo). */
export async function processarPendentes(limite = 5): Promise<number> {
  const itens = await reservar(null, limite);
  const res = await Promise.allSettled(itens.map(atender));
  const falha = res.find((x) => x.status === "rejected");
  if (falha) throw falha.reason;
  return itens.length;
}
