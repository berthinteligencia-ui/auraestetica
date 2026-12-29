import "server-only";
import type { Contact, WAMessage } from "baileys";
import { cifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { variantesTelefoneBR } from "@/modules/lembretes/utils";
import { cifrarRef } from "./midia";
import { extrairMensagem, ordenarVariantes, type MensagemRecebida } from "./extrair";

/** só as conversas mais recentes entram no sistema; o resto do histórico é descartado */
export const MAX_CONVERSAS = 30;
/** a tela mostra as 100 mais recentes */
const MAX_POR_CONVERSA = 100;
/** o histórico vem em pacotes: espera uma pausa antes de escolher as mais recentes */
const PAUSA_MS = 20_000;
const ESPERA_MAXIMA_MS = 90_000;

export type PacoteHistorico = { messages: WAMessage[]; contacts: Contact[]; chats?: unknown[]; syncType?: number | null; lidPnMappings?: { lid: string; pn: string }[] };

const numero = (jid: string | null | undefined) => (jid ? (/^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid)?.[1] ?? null) : null);
const porData = (a: MensagemRecebida, b: MensagemRecebida) => a.quando.getTime() - b.quando.getTime();
const variantes = (telefone: string) => ordenarVariantes(variantesTelefoneBR(telefone));

/**
 * Grava o histórico recente que o celular envia ao parear, limitado às MAX_CONVERSAS mais recentes.
 * Não aciona assistente, lembretes nem notificações. Uma instância por conexão.
 */
export class ImportadorHistorico {
  /** por telefone: a mesma pessoa pode aparecer com o número e com o endereço escondido (LID) */
  private acumuladas = new Map<string, MensagemRecebida[]>();
  private nomes = new Map<string, string>();
  private escolhidas = new Set<string>();
  private semNumero = 0;
  private desde: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private clinicaId: string, private proprioNumero: () => string | null) {}

  async receber(pacote: PacoteHistorico, telefoneDoLid: (lid: string) => Promise<string | null>): Promise<void> {
    const mapa = new Map((pacote.lidPnMappings ?? []).map((m) => [m.lid, m.pn]));
    const resolver = async (lid: string) => mapa.get(lid) ?? (await telefoneDoLid(lid));
    let grupos = 0;
    let ilegiveis = 0;
    let aproveitadas = 0;
    for (const bruta of pacote.messages) {
      if (!/@(s\.whatsapp\.net|lid)$/.test(bruta.key?.remoteJid ?? "")) { grupos += 1; continue; }
      const m = await extrairMensagem(bruta, resolver);
      if (!m) { ilegiveis += 1; continue; }
      if (!m.telefone) { this.semNumero += 1; continue; }
      aproveitadas += 1;
      const lista = this.acumuladas.get(m.telefone);
      if (lista) {
        lista.push(m);
        // o histórico completo pode ser enorme: não acumula o que não será gravado
        if (lista.length >= MAX_POR_CONVERSA * 3) lista.sort(porData).splice(0, lista.length - MAX_POR_CONVERSA);
      }
      else this.acumuladas.set(m.telefone, [m]);
      if (m.nome && !this.nomes.has(m.telefone)) this.nomes.set(m.telefone, m.nome);
    }
    for (const c of pacote.contacts) {
      const nome = (c.name || c.notify || c.verifiedName)?.trim();
      const fone = numero(c.phoneNumber) ?? numero(c.id) ?? numero(mapa.get(c.id));
      if (nome && fone) this.nomes.set(fone, nome);
    }
    // só quantidades: sem nomes, telefones nem conteúdo
    console.log(`[conversas] pacote de histórico (tipo ${pacote.syncType ?? "?"}): ${pacote.chats?.length ?? 0} conversa(s), ${pacote.messages.length} mensagem(ns) = ${aproveitadas} aproveitada(s), ${grupos} de grupo/status, ${ilegiveis} sem texto legível`);
    if (!pacote.messages.length && this.desde === null && !this.escolhidas.size) return; // só nomes, antes das mensagens: ficam guardados
    this.desde ??= Date.now();
    if (this.timer) clearTimeout(this.timer);
    const espera = Math.max(0, Math.min(PAUSA_MS, this.desde + ESPERA_MAXIMA_MS - Date.now()));
    this.timer = setTimeout(() => void this.gravar().catch((e) => console.error("[conversas] importar:", e instanceof Error ? e.message : "erro")), espera);
  }

  descartar() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.acumuladas.clear();
  }

  async gravar(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.desde = null;
    const lote = this.acumuladas;
    this.acumuladas = new Map();
    const semNumero = this.semNumero;
    this.semNumero = 0;
    lote.delete(this.proprioNumero() ?? ""); // anotações do número para ele mesmo

    for (const msgs of lote.values()) msgs.sort(porData);
    const recentes = [...lote].sort(([, a], [, b]) => b[b.length - 1].quando.getTime() - a[a.length - 1].quando.getTime());
    // depois de escolhidas, pacotes seguintes só completam as mesmas conversas
    for (const [fone] of recentes) if (this.escolhidas.size < MAX_CONVERSAS) this.escolhidas.add(fone);

    const admin = criarClienteAdmin();
    let gravadas = 0;
    let falhas = 0;
    for (const [fone, msgs] of recentes) {
      if (!this.escolhidas.has(fone)) continue;
      const { data, error } = await admin.rpc("conversa_importar", {
        p_clinica: this.clinicaId,
        p_jid: msgs[msgs.length - 1].jid,
        p_telefones: variantes(fone),
        p_nome: this.nomes.get(fone) ?? null,
        p_mensagens: msgs.slice(-MAX_POR_CONVERSA).map((m) => ({ id: m.id, tipo: m.tipo, texto: cifrar(m.texto), celular: m.doCelular, quando: m.quando.toISOString(), ...(m.midia ? { midia_mime: m.midia.mime, midia_tamanho: m.midia.tamanho, midia_ref: cifrarRef(m.midia) } : {}) })),
      });
      if (error) { falhas += 1; console.error("[conversas] importar:", error.message); }
      else gravadas += Number(data);
    }
    // o nome pode chegar em um pacote posterior ao das mensagens
    const contatos = [...this.escolhidas].flatMap((fone) => { const nome = this.nomes.get(fone); return nome ? variantes(fone).map((telefone) => ({ telefone, nome })) : []; });
    if (contatos.length) {
      const { error } = await admin.rpc("conversa_nomear", { p_clinica: this.clinicaId, p_contatos: contatos });
      if (error) console.error("[conversas] nomes:", error.message);
    }
    console.log(`[conversas] histórico: ${gravadas} mensagem(ns) gravada(s); ${this.escolhidas.size} conversa(s) mantida(s) de ${lote.size} recebida(s); ${semNumero} mensagem(ns) sem número, ${falhas} conversa(s) com erro`);
  }
}
