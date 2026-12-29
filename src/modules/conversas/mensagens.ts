"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { criarClienteServidor } from "@/lib/supabase/server";
import { apagarNoWhatsapp, editarNoWhatsapp, ErroWhatsapp, reagirNoWhatsapp } from "@/modules/whatsapp/conexao";
import type { ResultadoConversa } from "./actions";
import { nomePdf, reconhecer } from "./arquivo";
import { enviarArquivoDaEquipe, enviarTextoDaEquipe } from "./envio";
import { comEtiqueta } from "./etiqueta";
import { COLUNAS_MIDIA, obterArquivo, type LinhaMidia } from "./midia";
import { estaNoWhatsapp, MAX_DESTINOS, podeApagarParaTodos, podeEditar, podeEncaminhar, normalizar, type MensagemRegra } from "./regras";

const uuid = z.uuid();
const recusa = (erro: string): ResultadoConversa => ({ ok: false, erro });
type Linha = LinhaMidia & MensagemRegra & { texto_cifrado: string; provedor_id: string | null; conversas: { jid: string | null; clientes: { telefone_e164: string } } };
const COLUNAS = `${COLUNAS_MIDIA}, midia_tamanho, autor, autor_id, tipo, status, created_at, texto_cifrado, provedor_id, provedor_extras, apagada_em, conversas(jid, clientes(telefone_e164))`;

class Recusa extends Error {}

/** Lê pela RLS: só mensagens da própria clínica, e só para quem atende. */
async function abrir(id: string) {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(id).success) throw new Recusa("Mensagem inválida.");
  const { data, error } = await (await criarClienteServidor()).from("mensagens").select(COLUNAS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Recusa("Mensagem não encontrada.");
  const m = data as unknown as Linha;
  return { perfil, m, destino: m.conversas.jid ?? m.conversas.clientes.telefone_e164 };
}

/** O WhatsApp vem antes do banco: se ele recusar, a tela continua mostrando a verdade. */
async function executar(f: () => Promise<void>): Promise<ResultadoConversa> {
  try {
    await f();
    revalidatePath("/conversas");
    return { ok: true };
  } catch (e) {
    if (e instanceof Recusa || e instanceof ErroWhatsapp) return recusa(e.message);
    const m = e instanceof Error ? e.message : "erro";
    if (/schema cache|does not exist/i.test(m)) return recusa("O banco de dados está desatualizado: rode no Supabase a migration 0024.");
    console.error("[conversas] ação:", m.slice(0, 200));
    return recusa("Não foi possível concluir. Tente novamente.");
  }
}

async function gravar(tabela: "mensagens" | "conversas", id: string, clinicaId: string, valores: Record<string, unknown>): Promise<void> {
  const { error } = await criarClienteAdmin().from(tabela).update(valores).eq("id", id).eq("clinica_id", clinicaId);
  if (error) throw new Error(error.message);
}

export async function editarMensagem(id: string, texto: string): Promise<ResultadoConversa> {
  return executar(async () => {
    const { perfil, m, destino } = await abrir(id);
    const novo = String(texto ?? "").trim();
    if (!novo || novo.length > 4000) throw new Recusa("Escreva a mensagem, com no máximo 4.000 caracteres.");
    if (!podeEditar(m, perfil.id)) throw new Recusa("Só quem enviou pode editar, até 15 minutos depois do envio.");
    await editarNoWhatsapp(perfil.clinicaId, destino, m.provedor_id!, comEtiqueta(perfil.nome, novo));
    await gravar("mensagens", id, perfil.clinicaId, { texto_cifrado: cifrar(novo), editada_em: new Date().toISOString() });
  });
}

export async function apagarMensagem(id: string, paraTodos: boolean): Promise<ResultadoConversa> {
  return executar(async () => {
    const { perfil, m, destino } = await abrir(id);
    const agora = new Date().toISOString();
    if (paraTodos !== true) return gravar("mensagens", id, perfil.clinicaId, { oculta_em: agora });
    if (!podeApagarParaTodos(m)) throw new Recusa("Esta mensagem não pode mais ser apagada para o cliente.");
    await apagarNoWhatsapp(perfil.clinicaId, destino, [m.provedor_id!, ...(m.provedor_extras ?? [])]);
    await gravar("mensagens", id, perfil.clinicaId, { apagada_em: agora, texto_cifrado: cifrar("") });
  });
}

export async function reagirMensagem(id: string, emoji: string): Promise<ResultadoConversa> {
  return executar(async () => {
    const { perfil, m, destino } = await abrir(id);
    if (typeof emoji !== "string" || emoji.length > 16 || (emoji && !/\p{Extended_Pictographic}/u.test(emoji))) throw new Recusa("Reação inválida.");
    if (!estaNoWhatsapp(m)) throw new Recusa("Não é possível reagir a esta mensagem.");
    await reagirNoWhatsapp(perfil.clinicaId, destino, m.provedor_id!, m.autor !== "cliente", emoji);
    await gravar("mensagens", id, perfil.clinicaId, { reacao_equipe: emoji || null });
  });
}

export async function favoritarMensagem(id: string, favorita: boolean): Promise<ResultadoConversa> {
  return executar(async () => {
    const { perfil } = await abrir(id);
    await gravar("mensagens", id, perfil.clinicaId, { favorita: favorita === true });
  });
}

/** Encaminha para outras conversas do sistema. Vai com o nome de quem encaminhou e a marca "Encaminhada". */
export async function encaminharMensagem(id: string, conversas: string[]): Promise<ResultadoConversa> {
  let falhas = 0;
  const r = await executar(async () => {
    const { perfil, m } = await abrir(id);
    const destinos = z.array(uuid).min(1).max(MAX_DESTINOS).safeParse([...new Set(conversas)]);
    if (!destinos.success) throw new Recusa(`Escolha de 1 a ${MAX_DESTINOS} conversas.`);
    if (!podeEncaminhar(m)) throw new Recusa("Este tipo de mensagem não pode ser encaminhado pelo sistema.");
    const texto = decifrar(m.texto_cifrado);
    const encaminhada = { encaminhada: true };
    let enviar: (c: string) => Promise<ResultadoConversa>;
    if (m.midia_mime) {
      const dados = await obterArquivo(m).catch(() => {
        throw new Recusa("O arquivo não está disponível. Confira se o WhatsApp está conectado.");
      });
      const tipo = reconhecer(dados, m.midia_mime);
      if (!tipo) throw new Recusa("Este arquivo não pode ser encaminhado pelo sistema.");
      const [primeira, ...resto] = texto.replace(/^\[[^\]]+\]\s*/, "").split("\n");
      const pdf = tipo.classe === "documento";
      const arquivo = { dados, tipo, nome: pdf ? nomePdf(primeira) : "", legenda: (pdf ? resto : [primeira, ...resto]).join("\n").trim() };
      enviar = (c) => enviarArquivoDaEquipe(perfil, c, arquivo, encaminhada);
    } else enviar = (c) => enviarTextoDaEquipe(perfil, c, texto, encaminhada);
    let erro: string | undefined;
    for (const c of destinos.data) {
      const x = await enviar(c);
      if (!x.ok) {
        falhas += 1;
        erro = x.erro;
      }
    }
    if (falhas === destinos.data.length) throw new Recusa(erro ?? "Não foi possível encaminhar.");
  });
  return r.ok && falhas ? recusa(`${falhas === 1 ? "1 conversa não recebeu" : `${falhas} conversas não receberam`} a mensagem. As outras receberam.`) : r;
}

export type Destino = { id: string; nome: string };
export async function buscarDestinos(nome: string): Promise<Destino[]> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  let q = (await criarClienteServidor()).from("conversas").select("id, clientes!inner(nome)").order("ultima_mensagem_em", { ascending: false }).limit(30);
  const busca = String(nome ?? "").trim().slice(0, 60);
  if (busca) q = q.ilike("clientes.nome", `%${busca.replace(/[\\%_]/g, "\\$&")}%`);
  const { data } = await q;
  return ((data ?? []) as unknown as { id: string; clientes: { nome: string } }[]).map((c) => ({ id: c.id, nome: c.clientes.nome }));
}

export type Achado = { id: string; texto: string; minha: boolean; quando: string };
const LIMITE_BUSCA = 1000;
/** Os textos são cifrados: a busca abre as mensagens recentes no servidor e devolve só as que combinam. */
export async function buscarNaConversa(conversaId: string, termo: string, favoritas: boolean): Promise<{ achados: Achado[]; erro?: string }> {
  await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  const alvo = normalizar(String(termo ?? "").trim().slice(0, 100));
  if (!uuid.safeParse(conversaId).success || (!alvo && !favoritas)) return { achados: [] };
  let q = (await criarClienteServidor()).from("mensagens").select("id, autor, texto_cifrado, created_at").eq("conversa_id", conversaId).is("apagada_em", null).is("oculta_em", null);
  if (favoritas) q = q.eq("favorita", true);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(LIMITE_BUSCA);
  if (error) return { achados: [], erro: error.code === "42703" ? "O banco de dados está desatualizado: rode no Supabase a migration 0024." : "Não foi possível buscar." };
  const achados: Achado[] = [];
  for (const m of data ?? []) {
    let texto: string;
    try {
      texto = decifrar(m.texto_cifrado);
    } catch {
      continue;
    }
    if (alvo && !normalizar(texto).includes(alvo)) continue;
    achados.push({ id: m.id, texto: texto.slice(0, 300), minha: m.autor !== "cliente", quando: m.created_at });
    if (achados.length === 50) break;
  }
  return { achados };
}

export async function fixarConversa(id: string, fixar: boolean): Promise<ResultadoConversa> {
  return executar(() => mudarConversa(id, { fixada_em: fixar === true ? new Date().toISOString() : null }));
}

export async function marcarNaoLida(id: string): Promise<ResultadoConversa> {
  return executar(() => mudarConversa(id, { nao_lidas: 1 }));
}

async function mudarConversa(id: string, valores: Record<string, unknown>) {
  const perfil = await exigirPerfilAcao(PODE_EDITAR_CLIENTES);
  if (!uuid.safeParse(id).success) throw new Recusa("Conversa inválida.");
  await gravar("conversas", id, perfil.clinicaId, valores);
}
