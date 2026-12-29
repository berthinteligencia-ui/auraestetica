import "server-only";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import type { ArquivoEnvio, OpcoesEnvio } from "./aparelho";
import { ErroDesconectado, ErroWhatsapp, refazerErro, type TipoErro } from "./erros";
import type { SituacaoWhatsapp } from "./utils";

/** Lado das telas (Vercel) da fila que o motor atende. Tudo o que passa por ela é cifrado. */
export type Pedido =
  | { acao: "conectar"; telefone?: string }
  | { acao: "desconectar" }
  | { acao: "enviarTexto"; destino: string; texto: string; opcoes: OpcoesEnvio }
  | { acao: "enviarArquivo"; destino: string; arquivo: Omit<ArquivoEnvio, "dados"> & { caminho: string }; opcoes: OpcoesEnvio }
  | { acao: "editar"; destino: string; id: string; texto: string }
  | { acao: "apagar"; destino: string; ids: string[] }
  | { acao: "reagir"; destino: string; id: string; minha: boolean; emoji: string }
  | { acao: "marcarLidas"; jid: string; ids: string[] }
  | { acao: "guardarMidia"; mensagemId: string };
export type Resultado = { ok: true; valor: unknown } | { ok: false; tipo: TipoErro; erro: string };

export const DESLIGADO = "O computador que mantém o WhatsApp está desligado ou sem internet. Ligue o sistema nele e tente de novo.";
export const FALTA_ATUALIZAR = "O banco de dados está desatualizado: rode no Supabase o arquivo atualizar-0033.sql.";
export const faltaTabela = (m: string) => /schema cache|does not exist|could not find/i.test(m);

/** o motor olha a fila a cada 1 a 3 s; no banco, o pedido vence em 20 s se ninguém começar */
const COMECAR_MS = 10_000;
const CONSULTA_MS = 400;
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tabela = () => criarClienteAdmin().from("whatsapp_pedidos");

function falha(m: string): never {
  if (faltaTabela(m)) throw new ErroWhatsapp(FALTA_ATUALIZAR);
  throw new Error(m);
}
async function inserir(clinicaId: string, p: Pedido): Promise<string> {
  const { data, error } = await tabela().insert({ clinica_id: clinicaId, dados_cifrados: cifrar(JSON.stringify(p)) }).select("id").single();
  if (error) falha(error.message);
  return data!.id as string;
}

/**
 * Deixa o pedido e espera a resposta. Ninguém começou a tempo: cancela no banco (de forma atômica) e avisa que
 * não saiu. Se já começou e a resposta não veio, pode ter saído: quem está na tela confere, o sistema não repete.
 */
export async function pedir<T>(clinicaId: string, p: Pedido, prazoMs: number): Promise<T> {
  const id = await inserir(clinicaId, p);
  const inicio = Date.now();
  let comecou = false;
  while (Date.now() - inicio < prazoMs) {
    await dormir(CONSULTA_MS);
    const { data, error } = await tabela().select("status, resultado_cifrado").eq("id", id).maybeSingle();
    if (error) continue; // falha passageira: o pedido continua valendo
    if (data?.status === "feito") {
      await tabela().delete().eq("id", id);
      const r = JSON.parse(decifrar(data.resultado_cifrado as string)) as Resultado;
      if (!r.ok) throw refazerErro(r.tipo, r.erro);
      return r.valor as T;
    }
    comecou ||= data?.status === "executando";
    if (!comecou && Date.now() - inicio > COMECAR_MS) {
      const c = await criarClienteAdmin().rpc("whatsapp_pedido_cancelar", { p_id: id });
      if (c.data === true) throw new ErroDesconectado(DESLIGADO);
      comecou = !c.error;
    }
  }
  throw new ErroWhatsapp("O WhatsApp não confirmou a tempo. Confira no celular antes de enviar de novo.");
}

/** Para detalhes que não podem atrapalhar a tela. */
export async function pedirSemEsperar(clinicaId: string, p: Pedido): Promise<void> {
  await inserir(clinicaId, p).catch((e) => console.error("[fila]", e instanceof Error ? e.message : "erro"));
}

const parada = (erro: string | null): SituacaoWhatsapp => ({ status: "desconectado", qrcode: null, paircode: null, numero: null, nomePerfil: null, erro });

/** O que o motor publicou por último. Motor sem dar sinal há mais de 1 minuto = desconectado. */
export async function situacaoDoMotor(clinicaId: string): Promise<SituacaoWhatsapp> {
  const { data, error } = await criarClienteAdmin().rpc("whatsapp_situacao_ler", { p_clinica: clinicaId });
  if (error) {
    if (!faltaTabela(error.message)) console.error("[fila] situação:", error.message);
    return parada(faltaTabela(error.message) ? FALTA_ATUALIZAR : "Não foi possível consultar o WhatsApp.");
  }
  const r = data as { vivo: boolean; dados: string | null };
  if (!r.vivo) return parada(DESLIGADO);
  return r.dados ? (JSON.parse(decifrar(r.dados)) as SituacaoWhatsapp) : parada(null);
}
