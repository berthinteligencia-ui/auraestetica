import "server-only";
import makeWASocket, { Browsers, downloadMediaMessage, type AnyMessageContent, fetchLatestWaWebVersion, isJidBroadcast, isJidGroup, isJidNewsletter, makeCacheableSignalKeyStore, type WAMessage, type WAMessageContent, type WAMessageKey, type WASocket } from "baileys";
import QRCode from "qrcode";
import { clinicasPareadas, gravarSituacao } from "./dados";
import { ErroDesconectado, ErroNumero, ErroWhatsapp } from "./erros";
import { soTelas } from "@/lib/modo";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { apagarSessao, carregarSessao } from "./sessao";
import { acaoParaQueda, esperaReconexao, type SituacaoWhatsapp } from "./utils";

/**
 * Conexão DIRETA com o WhatsApp: o servidor é um "aparelho conectado" do número da clínica
 * (mesmo protocolo do WhatsApp Web). Não há API nem servidor de terceiros no caminho.
 *
 * A conexão vive na memória do processo Node; por isso o sistema precisa rodar em UM servidor
 * sempre ligado, não em hospedagem serverless; o resto do sistema usa conexao.ts, que sabe onde está rodando. O registro fica em globalThis porque
 * o Next carrega este arquivo mais de uma vez (instrumentation, páginas e ações).
 */
type Sessao = SituacaoWhatsapp & {
  sock: WASocket | null;
  pareado: boolean;
  tentativas: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** mensagens enviadas há pouco: o WhatsApp pede reenvio quando o destinatário não consegue abrir */
  enviadas: Map<string, WAMessageContent>;
  enderecos: Map<string, string>;
  fila: Promise<void>;
  /** gravações das credenciais, uma após a outra; reabrir espera a última terminar */
  gravacao: Promise<void>;
  historico: import("@/modules/conversas/historico").ImportadorHistorico | null;
  correspondencias: Awaited<ReturnType<typeof carregarSessao>>["correspondencias"] | null;
};

const g = globalThis as typeof globalThis & { __whatsapp?: Map<string, Sessao> };
const sessoes = (g.__whatsapp ??= new Map<string, Sessao>());

/** Só mensagens de erro, sem conteúdo: o log do protocolo pode carregar telefones e chaves. */
type Registrador = NonNullable<Parameters<typeof makeCacheableSignalKeyStore>[1]>;
const mudo = () => {};
const registrador: Registrador = { level: "error", child: () => registrador, trace: mudo, debug: mudo, info: mudo, warn: mudo, error: (_o: unknown, m?: string) => m && console.error("[whatsapp]", m) };
const relatar = (onde: string) => (e: unknown) => console.error(`[whatsapp] ${onde}:`, e instanceof Error ? e.message : "erro desconhecido");

export const clinicasAbertas = (): string[] => [...sessoes.keys()];

export function situacao(clinicaId: string): SituacaoWhatsapp {
  const s = sessoes.get(clinicaId);
  return { status: s?.status ?? "desconectado", qrcode: s?.qrcode ?? null, paircode: s?.paircode ?? null, numero: s?.numero ?? null, nomePerfil: s?.nomePerfil ?? null, erro: s?.erro ?? null };
}

function novaSessao(): Sessao {
  return { status: "conectando", qrcode: null, paircode: null, numero: null, nomePerfil: null, erro: null, sock: null, pareado: false, tentativas: 0, timer: null, enviadas: new Map(), enderecos: new Map(), fila: Promise.resolve(), gravacao: Promise.resolve(), correspondencias: null, historico: null };
}

function fechar(s: Sessao) {
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  const sock = s.sock;
  s.sock = null; // eventos do socket antigo passam a ser ignorados
  sock?.end(undefined);
}

/** Inicia (ou reinicia) a conexão. Sem telefone: QR code. Com telefone: código de pareamento. */
export async function conectar(clinicaId: string, telefone?: string): Promise<SituacaoWhatsapp> {
  const atual = sessoes.get(clinicaId);
  if (atual?.status === "conectado") return situacao(clinicaId);
  if (atual) fechar(atual);
  const s = novaSessao();
  sessoes.set(clinicaId, s);
  try {
    await abrir(clinicaId, s, telefone);
  } catch (e) {
    relatar("abrir")(e);
    s.status = "desconectado";
    s.erro = /could not find the table|schema cache|does not exist/i.test(e instanceof Error ? e.message : "")
      ? "O banco de dados está desatualizado: rode no Supabase as migrations que faltam (até a 0021) e tente de novo."
      : "Não foi possível iniciar a conexão. Confira o banco de dados e a internet do servidor.";
  }
  return situacao(clinicaId);
}

async function abrir(clinicaId: string, s: Sessao, telefone?: string): Promise<void> {
  if (soTelas()) throw new Error("o WhatsApp não pode ser aberto na Vercel"); // derrubaria a conexão verdadeira
  await s.gravacao;
  await s.correspondencias?.descarregar().catch(relatar("gravar contatos"));
  const { creds, keys, salvarCreds, correspondencias } = await carregarSessao(clinicaId);
  if (!creds.account) {
    // o celular só manda o histórico ao parear: sem a função no banco ele se perderia (lista vazia = só confere)
    const { error } = await criarClienteAdmin().rpc("conversa_importar", { p_clinica: clinicaId, p_jid: "0@lid", p_telefones: [], p_nome: null, p_mensagens: [] });
    if (error) throw new Error(error.message);
    const midia = await criarClienteAdmin().from("mensagens").select("midia_mime").limit(1);
    if (midia.error) throw new Error(midia.error.message);
  }
  const { version } = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(5_000) }); // sem rede, devolve a versão embutida
  if (sessoes.get(clinicaId) !== s) return; // outra tentativa assumiu enquanto carregava
  s.correspondencias = correspondencias;
  s.pareado = Boolean(creds.account);

  const sock = makeWASocket({
    auth: { creds, keys: makeCacheableSignalKeyStore(keys, registrador) },
    version,
    logger: registrador,
    browser: Browsers.macOS("Desktop"),
    countryCode: "BR",
    markOnlineOnConnect: false, // o celular da clínica continua recebendo notificações
    // o resumo do histórico pode vir com quase nenhuma conversa: pede o completo (só para aplicativo
    // "Desktop") e o importador guarda apenas as mais recentes
    syncFullHistory: true,
    shouldSyncHistoryMessage: () => true,
    emitOwnEvents: false, // o que o sistema envia já é registrado por ele
    shouldIgnoreJid: (jid) => Boolean(isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)),
    getMessage: async (chave) => (chave.id ? s.enviadas.get(chave.id) : undefined),
  });
  s.sock = sock;
  const vigente = () => s.sock === sock;
  let pediuCodigo = false;

  sock.ev.on("creds.update", () => {
    s.gravacao = s.gravacao.then(salvarCreds).catch(relatar("salvar sessão"));
  });

  sock.ev.on("connection.update", async (u) => {
    if (!vigente()) return;
    try {
      if (u.qr) {
        if (telefone) {
          if (pediuCodigo) return;
          pediuCodigo = true;
          const codigo = await sock.requestPairingCode(telefone);
          if (vigente()) s.paircode = `${codigo.slice(0, 4)}-${codigo.slice(4)}`;
        } else {
          const img = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
          if (vigente()) s.qrcode = img;
        }
      }
      if (u.connection === "open") {
        Object.assign(s, { status: "conectado", qrcode: null, paircode: null, erro: null, tentativas: 0, pareado: true });
        s.numero = sock.user?.id.split(/[:@]/)[0] ?? null;
        s.nomePerfil = sock.user?.name ?? null;
        await gravarSituacao(clinicaId, { status: "conectado", pareado: true, numero: s.numero, nomePerfil: s.nomePerfil });
      }
      if (u.connection === "close") {
        const codigo = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        await tratarQueda(clinicaId, s, codigo);
      }
    } catch (e) {
      relatar("atualização da conexão")(e);
      if (telefone && !s.pareado && vigente()) {
        fechar(s);
        Object.assign(s, { status: "desconectado", erro: "O WhatsApp não aceitou gerar o código para este número. Tente pelo QR code." });
      }
    }
  });

  sock.ev.on("messaging-history.set", (pacote) => {
    s.fila = s.fila
      .then(async () => {
        const { ImportadorHistorico } = await import("@/modules/conversas/historico");
        if (sessoes.get(clinicaId) !== s) return; // desconectou enquanto o pacote esperava
        s.historico ??= new ImportadorHistorico(clinicaId, () => s.numero);
        await s.historico.receber(pacote, (lid) => sock.signalRepository.lidMapping.getPNForLID(lid));
      })
      .catch(relatar("importar histórico"));
  });

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    console.log(`[whatsapp] ${messages.length} mensagem(ns) do WhatsApp (${type})`); // sem conteúdo nem telefone
    // "append" também importa: são as mensagens que chegaram com o servidor desligado
    for (const m of messages) {
      s.fila = s.fila.then(() => entregar(clinicaId, sock, m)).catch(relatar("receber mensagem"));
    }
  });

  // edições, exclusões e reações entram na mesma fila: a mensagem a que se referem já precisa estar registrada
  const telefoneDoLid = (lid: string) => sock.signalRepository.lidMapping.getPNForLID(lid);
  sock.ev.on("messages.update", (mudancas) => {
    for (const u of mudancas) {
      if (u.update.status) void comEventos((e) => e.receberEntrega(clinicaId, u)).catch(relatar("entrega"));
      if (u.update.messageStubType || u.update.message) s.fila = s.fila.then(() => comEventos((e) => e.receberMudanca(clinicaId, u, telefoneDoLid))).catch(relatar("edição"));
    }
  });
  sock.ev.on("messages.reaction", (reacoes) => {
    for (const r of reacoes) s.fila = s.fila.then(() => comEventos((e) => e.receberReacao(clinicaId, r, telefoneDoLid))).catch(relatar("reação"));
  });
}

async function comEventos(f: (e: typeof import("@/modules/conversas/eventos")) => Promise<void>) {
  await f(await import("@/modules/conversas/eventos"));
}

async function entregar(clinicaId: string, sock: WASocket, m: WAMessage) {
  const { receberMensagem } = await import("@/modules/conversas/entrada");
  await receberMensagem(clinicaId, m, (lid) => sock.signalRepository.lidMapping.getPNForLID(lid));
}

async function tratarQueda(clinicaId: string, s: Sessao, codigo: number | undefined) {
  const { acao, mensagem } = acaoParaQueda(codigo, s.pareado);
  fechar(s);
  s.qrcode = null;
  s.paircode = null;
  s.erro = mensagem;
  if (acao === "reiniciar" || acao === "reconectar") {
    s.status = "conectando";
    const espera = acao === "reiniciar" ? 0 : esperaReconexao(s.tentativas++);
    const tentar = () => {
      if (sessoes.get(clinicaId) !== s) return;
      abrir(clinicaId, s).catch((e) => {
        relatar("reconectar")(e);
        if (sessoes.get(clinicaId) === s) s.timer = setTimeout(tentar, esperaReconexao(s.tentativas++));
      });
    };
    s.timer = setTimeout(tentar, espera);
    if (acao === "reconectar") await gravarSituacao(clinicaId, { status: "conectando" });
    return;
  }
  s.status = "desconectado";
  if (acao === "esquecer") {
    await s.correspondencias?.descartar();
    s.correspondencias = null;
    await apagarSessao(clinicaId);
    s.pareado = false;
  }
  await gravarSituacao(clinicaId, { status: "desconectado", pareado: s.pareado, ...(s.pareado ? {} : { numero: null, nomePerfil: null }) });
}

/** Sai do WhatsApp (some da lista de aparelhos do celular) e apaga a sessão guardada. */
export async function desconectar(clinicaId: string): Promise<void> {
  const s = sessoes.get(clinicaId);
  sessoes.delete(clinicaId);
  if (s?.sock) {
    const sock = s.sock;
    s.sock = null;
    await sock.logout().catch(relatar("sair"));
    sock.end(undefined);
  }
  if (s) fechar(s);
  s?.historico?.descartar();
  await s?.correspondencias?.descartar();
  await apagarSessao(clinicaId);
  await gravarSituacao(clinicaId, { status: "desconectado", pareado: false, numero: null, nomePerfil: null });
}

const ENVIO_MS = 30_000;
function comPrazo<T>(p: Promise<T>, ms = ENVIO_MS, aviso = "O WhatsApp não confirmou o envio a tempo."): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new ErroWhatsapp(aviso)), ms); })]).finally(() => clearTimeout(t));
}

/** Queda rápida de internet: espera a reconexão automática, se houver uma em andamento. */
async function aguardarConexao(clinicaId: string, ms: number): Promise<void> {
  const fim = Date.now() + ms;
  while (sessoes.get(clinicaId)?.status === "conectando" && Date.now() < fim) await new Promise((f) => setTimeout(f, 1000));
}

/** Como enviarTexto, mas atravessa uma queda da conexão. Para mensagens automáticas, sem ninguém na tela para tentar de novo. */
export async function enviarTextoComEspera(clinicaId: string, destino: string, texto: string): Promise<string | null> {
  await aguardarConexao(clinicaId, 90_000);
  try {
    return await enviarTexto(clinicaId, destino, texto);
  } catch (e) {
    // conectado e sem confirmação a tempo: pode ter chegado, então não repete
    const caiu = e instanceof ErroDesconectado || !(e instanceof ErroWhatsapp) || sessoes.get(clinicaId)?.status !== "conectado";
    if (!caiu || e instanceof ErroNumero) throw e;
    await new Promise((f) => setTimeout(f, 3000)); // a queda pode levar um instante para ser percebida
    await aguardarConexao(clinicaId, 90_000);
    return enviarTexto(clinicaId, destino, texto);
  }
}

/** Envia texto para um telefone (E.164 ou só dígitos) ou para o endereço (jid) de uma conversa. Devolve o id da mensagem. */
export function enviarTexto(clinicaId: string, destino: string, texto: string, opcoes: OpcoesEnvio = {}): Promise<string | null> {
  return enviar(clinicaId, destino, { text: texto, ...marcaEncaminhada(opcoes) }, ENVIO_MS, opcoes.citar);
}

/** Mensagem citada em uma resposta. minha = enviada pela clínica. */
export type Citada = { id: string; minha: boolean; texto: string };
export type OpcoesEnvio = { citar?: Citada; encaminhada?: boolean };
const marcaEncaminhada = (o: OpcoesEnvio) => (o.encaminhada ? { contextInfo: { isForwarded: true, forwardingScore: 1 } } : {});
const chave = (jid: string, id: string, minha: boolean): WAMessageKey => ({ remoteJid: jid, id, fromMe: minha });

export async function editarNoWhatsapp(clinicaId: string, destino: string, id: string, texto: string): Promise<void> {
  await enviar(clinicaId, destino, (jid) => ({ text: texto, edit: chave(jid, id, true) }), ENVIO_MS);
}

export async function apagarNoWhatsapp(clinicaId: string, destino: string, ids: string[]): Promise<void> {
  for (const id of ids) await enviar(clinicaId, destino, (jid) => ({ delete: chave(jid, id, true) }), ENVIO_MS);
}

/** Texto vazio retira a reação. */
export async function reagirNoWhatsapp(clinicaId: string, destino: string, id: string, minha: boolean, emoji: string): Promise<void> {
  await enviar(clinicaId, destino, (jid) => ({ react: { text: emoji, key: chave(jid, id, minha) } }), ENVIO_MS);
}

/** Avisa o WhatsApp que a equipe leu (respeita a privacidade configurada no celular). Nunca lança erro. */
export async function marcarLidasNoWhatsapp(clinicaId: string, jid: string, ids: string[]): Promise<void> {
  const s = sessoes.get(clinicaId);
  if (!s?.sock || s.status !== "conectado" || !ids.length) return;
  await s.sock.readMessages(ids.map((id) => chave(jid, id, false))).catch(relatar("marcar como lida"));
}

/** Mostra "digitando…" para o cliente até parar() ser chamado. É só um detalhe visual: nunca lança erro. */
export function mostrarDigitando(clinicaId: string, jid: string | null): { parar: () => void } {
  const sinal = (tipo: "composing" | "paused") => {
    const s = sessoes.get(clinicaId);
    if (jid && s?.sock && s.status === "conectado") void s.sock.sendPresenceUpdate(tipo, jid).catch(() => {});
  };
  sinal("composing");
  const t = setInterval(() => sinal("composing"), 8_000); // o WhatsApp apaga o aviso sozinho depois de alguns segundos
  return {
    parar: () => {
      clearInterval(t);
      sinal("paused");
    },
  };
}

export type ArquivoEnvio = { classe: "imagem" | "áudio" | "documento"; mime: string; voz: boolean; dados: Buffer; nome: string; legenda: string };

export function enviarArquivo(clinicaId: string, destino: string, a: ArquivoEnvio, opcoes: OpcoesEnvio = {}): Promise<string | null> {
  const conteudo: AnyMessageContent =
    a.classe === "imagem"
      ? { image: a.dados, mimetype: a.mime, caption: a.legenda }
      : a.classe === "áudio"
        ? { audio: a.dados, mimetype: a.voz ? "audio/ogg; codecs=opus" : a.mime, ptt: a.voz }
        : { document: a.dados, mimetype: a.mime, fileName: a.nome, caption: a.legenda };
  return enviar(clinicaId, destino, { ...conteudo, ...marcaEncaminhada(opcoes) } as AnyMessageContent, 90_000, opcoes.citar);
}

async function enviar(clinicaId: string, destino: string, conteudo: AnyMessageContent | ((jid: string) => AnyMessageContent), prazoMs: number, citar?: Citada): Promise<string | null> {
  const s = sessoes.get(clinicaId);
  if (!s?.sock || s.status !== "conectado") throw new ErroDesconectado("WhatsApp desconectado. Conecte em Configurações → WhatsApp.");
  const sock = s.sock;

  let jid = destino;
  if (!destino.includes("@")) {
    const numero = destino.replace(/\D/g, "");
    // pergunta ao WhatsApp o endereço certo: resolve números brasileiros com/sem o 9º dígito
    const conhecido = s.enderecos.get(numero);
    const achado = conhecido ? { jid: conhecido, exists: true } : (await comPrazo(sock.onWhatsApp(numero)))?.[0];
    if (!achado?.exists) throw new ErroNumero("Este número não tem WhatsApp.");
    s.enderecos.set(numero, achado.jid);
    jid = achado.jid;
  }
  const enviada = await comPrazo(
    sock.sendMessage(jid, typeof conteudo === "function" ? conteudo(jid) : conteudo, citar ? { quoted: { key: chave(jid, citar.id, citar.minha), message: { conversation: citar.texto } } as WAMessage } : undefined),
    prazoMs,
  );
  const id = enviada?.key.id ?? null;
  if (id && enviada?.message) {
    s.enviadas.set(id, enviada.message);
    if (s.enviadas.size > 500) s.enviadas.delete(s.enviadas.keys().next().value!);
  }
  return id;
}

/** Baixa e abre o arquivo de uma mensagem. Se ele já saiu do servidor do WhatsApp, pede ao celular que o envie de novo. */
export async function baixarDoWhatsapp(clinicaId: string, ref: Pick<WAMessage, "key" | "message">, maxBytes: number): Promise<Buffer> {
  const s = sessoes.get(clinicaId);
  if (!s?.sock || s.status !== "conectado") throw new ErroWhatsapp("WhatsApp desconectado.");
  const sock = s.sock;
  const baixar = async () => {
    const fluxo = await downloadMediaMessage(ref as WAMessage, "stream", {}, { logger: registrador, reuploadRequest: sock.updateMediaMessage });
    const partes: Buffer[] = [];
    let total = 0;
    for await (const p of fluxo) {
      total += p.length;
      if (total > maxBytes) throw new ErroWhatsapp("Arquivo grande demais."); // sair do laço encerra o download
      partes.push(p as Buffer);
    }
    return Buffer.concat(partes);
  };
  return comPrazo(baixar(), 90_000, "O WhatsApp não entregou o arquivo a tempo.");
}

export async function reconectarTodas(): Promise<void> {
  if (soTelas()) return;
  for (const id of await clinicasPareadas()) {
    if (sessoes.has(id)) continue;
    await gravarSituacao(id, { status: "conectando" });
    await conectar(id);
  }
}
