import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { ErroIa, erroPorStatus, type Ia, type ModeloIa } from "../ia";
import type { EntradaIa, ResultadoChamada, Rodada, SessaoIa } from "./tipos";

export type ClienteClaude = Pick<Anthropic, "beta">;
const cliente = (chave: string) => new Anthropic({ apiKey: chave, authToken: null, maxRetries: 1 });

/** Modelos antigos não aceitam nível de esforço; nem todos têm outro modelo de reserva para recusas. */
const SEM_ESFORCO = /^claude-(3|haiku-4|sonnet-4-(0|5|2)|opus-4-(0|1|2))/;
const COM_RESERVA = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/;

export function sessaoClaude(ia: Ia, e: EntradaIa, c: ClienteClaude = cliente(ia.chave)): SessaoIa {
  const messages: Anthropic.Beta.BetaMessageParam[] = [...e.historico];
  const imagens = (e.anexos ?? []).filter((a) => a.mime === "image/jpeg");
  if (imagens.length) {
    const ultima = messages.pop();
    messages.push({ role: "user", content: [...imagens.map((a) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: a.base64 } })), { type: "text", text: String(ultima?.content ?? "") }] });
  }
  return {
    async rodada(resultados: ResultadoChamada[] | null, prazoMs: number): Promise<Rodada> {
      if (resultados) messages.push({ role: "user", content: resultados.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.texto, ...(r.erro ? { is_error: true } : {}) })) });
      let r: Anthropic.Beta.BetaMessage;
      try {
        r = await c.beta.messages.create(
          {
            model: ia.modelo,
            max_tokens: 8000,
            ...(SEM_ESFORCO.test(ia.modelo) ? {} : { output_config: { effort: "low" as const } }), // atendimento curto: resposta rápida
            // se um filtro de segurança recusar por engano, outro modelo responde
            ...(COM_RESERVA.test(ia.modelo) ? { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const } : {}),
            system: [
              { type: "text", text: e.estavel, cache_control: { type: "ephemeral" } },
              { type: "text", text: e.variavel },
            ],
            tools: e.ferramentas.map((f) => ({ name: f.name, description: f.description, input_schema: f.input_schema as Anthropic.Beta.BetaTool.InputSchema })),
            messages,
          },
          { timeout: prazoMs },
        );
      } catch (err) {
        if (err instanceof Anthropic.APIError) throw erroPorStatus("claude", err.status);
        throw err;
      }
      if (r.stop_reason === "end_turn") return { texto: r.content.filter((b) => b.type === "text").map((b) => b.text).join("\n"), chamadas: null };
      // max_tokens, refusal etc. podem deixar chamadas incompletas: nada é executado
      if (r.stop_reason !== "tool_use") throw new ErroIa(`O Claude parou por ${r.stop_reason}.`);
      messages.push({ role: "assistant", content: r.content });
      return { texto: null, chamadas: r.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, nome: b.name, args: b.input }] : [])) };
    },
  };
}

export async function modelosClaude(chave: string): Promise<ModeloIa[]> {
  try {
    const r: ModeloIa[] = [];
    for await (const m of cliente(chave).models.list({ limit: 100 }, { timeout: 15_000 })) r.push({ id: m.id, nome: m.display_name });
    return r;
  } catch (err) {
    if (err instanceof Anthropic.APIError) throw erroPorStatus("claude", err.status);
    throw err;
  }
}
