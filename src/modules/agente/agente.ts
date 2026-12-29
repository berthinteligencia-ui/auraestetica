import "server-only";
import { definirFerramentas, executarFerramenta, type ContextoFerramentas } from "./ferramentas";
import type { Ia, ModeloIa, Provedor } from "./ia";
import { limparResposta } from "./prompt";
import { modelosClaude, sessaoClaude, type ClienteClaude } from "./provedores/claude";
import { modelosGemini, sessaoGemini } from "./provedores/gemini";
import type { EntradaIa, ResultadoChamada, SessaoIa, Turno } from "./provedores/tipos";

const MAX_RODADAS = 8;
/** tudo precisa caber na reserva de 3 min da conversa */
const PRAZO_TOTAL_MS = 90_000;
const PRAZO_CHAMADA_MS = 45_000;

export type RespostaAgente = { texto: string; transferir: string | null; /** resposta a uma dúvida da equipe: nada vai para o cliente */ paraEquipe?: string };
/** depois destas, o cliente precisa receber a mensagem */
const MEXE_NA_AGENDA = ["propor_horario", "aceitar_horario", "cancelar_consulta", "confirmar_consulta"];
export class ErroAgente extends Error {}

const abrirSessao = (ia: Ia, e: EntradaIa, claude?: ClienteClaude): SessaoIa => (ia.provedor === "gemini" ? sessaoGemini(ia, e) : sessaoClaude(ia, e, claude));

export const listarModelos = (provedor: Provedor, chave: string): Promise<ModeloIa[]> => (provedor === "gemini" ? modelosGemini(chave) : modelosClaude(chave));

/** Uma pergunta curta com as ferramentas de verdade: confirma chave, crédito e se o modelo serve. */
export async function testarIa(ia: Ia): Promise<void> {
  await abrirSessao(ia, { estavel: "Você está em um teste de conexão.", variavel: "Não use ferramentas.", historico: [{ role: "user", content: "Responda apenas: ok" }], ferramentas: definirFerramentas(true, true) }).rodada(null, 30_000);
}

/**
 * Conversa com a IA até ela ter a mensagem final, executando as ferramentas pedidas.
 * Lança erro quando não há resposta confiável: quem chama passa a conversa para a equipe.
 */
export async function gerarResposta(entrada: { estavel: string; variavel: string; historico: Turno[]; ctx: ContextoFerramentas }, ia: Ia, claude?: ClienteClaude): Promise<RespostaAgente> {
  const limite = Date.now() + PRAZO_TOTAL_MS;
  const sessao = abrirSessao(ia, { ...entrada, ferramentas: definirFerramentas(entrada.ctx.podeAgendar, entrada.ctx.equipe, entrada.ctx.aprovados) }, claude);
  let resultados: ResultadoChamada[] | null = null;
  let transferir: string | null = null;
  let mudouAgenda = false;

  for (let i = 0; i < MAX_RODADAS; i++) {
    const resta = limite - Date.now();
    if (resta < 5_000) throw new ErroAgente("tempo esgotado");
    const r = await sessao.rodada(resultados, Math.min(PRAZO_CHAMADA_MS, resta));
    if (!r.chamadas) {
      const texto = limparResposta(r.texto);
      if (texto) return { texto, transferir };
      throw new ErroAgente("resposta vazia");
    }
    resultados = [];
    // em sequência: duas ações na agenda na mesma rodada não podem disputar o mesmo horário
    for (const c of r.chamadas) {
      let res = await executarFerramenta(entrada.ctx, c.nome, c.args);
      if (res.paraEquipe && !mudouAgenda) return { texto: "", transferir: null, paraEquipe: limparResposta(res.paraEquipe) };
      // horário proposto ou consulta alterada: o cliente precisa saber
      if (res.paraEquipe) res = { texto: "Você já registrou a resposta dela. Escreva agora a mensagem final para o cliente; a equipe recebe uma cópia.", erro: true };
      if (MEXE_NA_AGENDA.includes(c.nome) && !res.erro) mudouAgenda = true;
      if (res.transferir) transferir = res.transferir;
      resultados.push({ id: c.id, nome: c.nome, texto: res.texto, erro: Boolean(res.erro) });
    }
  }
  throw new ErroAgente("rodadas demais");
}
