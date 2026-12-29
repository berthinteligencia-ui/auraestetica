import "server-only";
import { BufferJSON } from "baileys";
import { cifrar, cifrarBytes, decifrar, decifrarBytes } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { baixarDoWhatsapp } from "@/modules/whatsapp/conexao";
import type { Midia } from "./extrair";

const BUCKET = "conversas";
/** arquivos maiores não são guardados: continuam no celular */
export const MAX_BYTES = 25 * 1024 * 1024;
const SIMULTANEOS = 2;

export type LinhaMidia = { id: string; clinica_id: string; conversa_id: string; midia_mime: string | null; midia_ref_cifrada: string | null; midia_caminho: string | null };
export const COLUNAS_MIDIA = "id, clinica_id, conversa_id, midia_mime, midia_ref_cifrada, midia_caminho";

export const cifrarRef = (m: Midia) => cifrar(JSON.stringify(m.ref, BufferJSON.replacer));

/** O bucket é criado no primeiro uso; sempre privado (só o servidor lê). */
async function enviar(caminho: string, dados: Buffer): Promise<void> {
  const storage = criarClienteAdmin().storage;
  const tentar = () => storage.from(BUCKET).upload(caminho, dados, { contentType: "application/octet-stream", upsert: true });
  let { error } = await tentar();
  if (error && /bucket not found/i.test(error.message)) {
    const criado = await storage.createBucket(BUCKET, { public: false });
    if (criado.error && !/already exists/i.test(criado.error.message)) throw new Error(criado.error.message);
    ({ error } = await tentar());
  }
  if (error) throw new Error(error.message);
}

const emAndamento = new Map<string, Promise<Buffer>>();

/** Conteúdo do arquivo: do Storage ou, se ainda não foi guardado, direto do WhatsApp (e guarda). */
export function obterArquivo(l: LinhaMidia): Promise<Buffer> {
  const atual = emAndamento.get(l.id);
  if (atual) return atual;
  const p = carregar(l).finally(() => emAndamento.delete(l.id));
  emAndamento.set(l.id, p);
  return p;
}

async function carregar(l: LinhaMidia): Promise<Buffer> {
  const admin = criarClienteAdmin();
  if (l.midia_caminho) {
    const { data, error } = await admin.storage.from(BUCKET).download(l.midia_caminho);
    if (error) throw new Error(error.message);
    return decifrarBytes(Buffer.from(await data.arrayBuffer()));
  }
  if (!l.midia_ref_cifrada) throw new Error("mensagem sem arquivo");
  const dados = await baixarDoWhatsapp(l.clinica_id, JSON.parse(decifrar(l.midia_ref_cifrada), BufferJSON.reviver), MAX_BYTES);
  const caminho = `${l.clinica_id}/${l.conversa_id}/${l.id}`;
  try {
    await enviar(caminho, cifrarBytes(dados));
    const { data: linhas, error } = await admin.from("mensagens").update({ midia_caminho: caminho }).eq("id", l.id).select("id");
    if (error) throw new Error(error.message);
    // o cliente foi anonimizado enquanto o arquivo baixava: não pode sobrar cópia
    if (!linhas?.length) await admin.storage.from(BUCKET).remove([caminho]);
  } catch (e) {
    console.error("[midia] guardar:", e instanceof Error ? e.message : "erro"); // quem abriu ainda recebe o arquivo
  }
  return dados;
}

/** Arquivo que a equipe vai enviar: guarda antes, para aparecer na conversa mesmo se o envio falhar. */
export async function guardarEnviado(m: { id: string; clinica_id: string; conversa_id: string }, mime: string, dados: Buffer): Promise<void> {
  const caminho = `${m.clinica_id}/${m.conversa_id}/${m.id}`;
  await enviar(caminho, cifrarBytes(dados));
  const { error } = await criarClienteAdmin().from("mensagens").update({ tipo: "midia", midia_mime: mime, midia_tamanho: dados.length, midia_caminho: caminho }).eq("id", m.id);
  if (error) {
    await criarClienteAdmin().storage.from(BUCKET).remove([caminho]);
    throw new Error(error.message);
  }
}

let ativos = 0;
const espera: (() => void)[] = [];

/** Anota a mídia na mensagem já registrada e baixa o arquivo em segundo plano. */
export async function guardarMidia(conversaId: string, provedorId: string, m: Midia): Promise<void> {
  const { data, error } = await criarClienteAdmin()
    .from("mensagens")
    .update({ midia_mime: m.mime, midia_tamanho: m.tamanho, midia_ref_cifrada: cifrarRef(m) })
    .eq("conversa_id", conversaId)
    .eq("provedor_id", provedorId)
    .select(COLUNAS_MIDIA);
  if (error) throw new Error(error.message);
  const linha = (data ?? [])[0] as LinhaMidia | undefined;
  if (!linha || (m.tamanho ?? 0) > MAX_BYTES) return;
  if (ativos >= SIMULTANEOS) await new Promise<void>((r) => espera.push(r));
  ativos += 1;
  try {
    await obterArquivo(linha);
  } finally {
    ativos -= 1;
    espera.shift()?.();
  }
}

/** Rotina: apaga do Storage os arquivos de mensagens que não existem mais. */
export async function limparMidias(): Promise<number> {
  const admin = criarClienteAdmin();
  const { data, error } = await admin.from("midias_apagar").select("caminho").order("created_at").limit(100);
  if (error) throw new Error(error.message);
  const caminhos = (data ?? []).map((x) => x.caminho as string);
  if (!caminhos.length) return 0;
  const r = await admin.storage.from(BUCKET).remove(caminhos);
  if (r.error) throw new Error(r.error.message);
  const d = await admin.from("midias_apagar").delete().in("caminho", caminhos);
  if (d.error) throw new Error(d.error.message);
  return caminhos.length;
}
