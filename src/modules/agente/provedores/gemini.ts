import "server-only";
import { ErroIa, erroPorStatus, limiteGemini, type Ia, type ModeloIa } from "../ia";
import type { EntradaIa, ResultadoChamada, Rodada, SessaoIa } from "./tipos";

const BASE = "https://generativelanguage.googleapis.com/v1beta";

type Parte = { text?: string; inlineData?: { mimeType: string; data: string }; thought?: boolean; thoughtSignature?: string; functionCall?: { id?: string; name: string; args?: unknown }; functionResponse?: unknown };
type Conteudo = { role: string; parts: Parte[] };
type Resposta = { candidates?: { content?: Conteudo; finishReason?: string }[]; promptFeedback?: { blockReason?: string } };

/** A chave vai no cabeçalho, nunca no endereço (que aparece em logs). Uma nova tentativa em falha passageira. */
async function pedir<T>(chave: string, caminho: string, prazoMs: number, corpo?: unknown): Promise<T> {
  const fim = Date.now() + prazoMs;
  for (let tentativa = 0; ; tentativa++) {
    let status: number | undefined;
    let limite: ReturnType<typeof limiteGemini> | null = null;
    try {
      const r = await fetch(`${BASE}/${caminho}`, {
        method: corpo ? "POST" : "GET",
        headers: { "x-goog-api-key": chave, ...(corpo ? { "content-type": "application/json" } : {}) },
        body: corpo ? JSON.stringify(corpo) : undefined,
        signal: AbortSignal.timeout(Math.max(1000, fim - Date.now())),
      });
      if (r.ok) return (await r.json()) as T;
      status = r.status;
      const detalhe = await r.text().catch(() => "");
      if (status === 400 && detalhe.includes("API_KEY_INVALID")) status = 401; // o Google responde 400 para chave errada
      if (status === 429) {
        limite = limiteGemini(detalhe);
        console.warn("[gemini] limite de uso:", limite.cota || "sem detalhe");
      }
    } catch {
      status = undefined; // rede ou prazo
    }
    const passageira = status === undefined || status === 429 || status >= 500;
    const espera = limite ? limite.esperarMs : 1000;
    // só espera se ainda sobrar tempo para a resposta
    if (!passageira || tentativa > 0 || espera === null || fim - Date.now() < espera + 5000) throw limite ? new ErroIa(limite.mensagem, 429) : erroPorStatus("gemini", status);
    await new Promise((f) => setTimeout(f, espera));
  }
}

/** Só o que o Gemini usa do esquema; a validação completa acontece ao executar a ferramenta. */
function simplificar(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(simplificar);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === "$schema" || k === "additionalProperties" || ((k === "pattern" || k === "format") && typeof x === "string"))).map(([k, x]) => [k, simplificar(x)]));
}

export function sessaoGemini(ia: Ia, e: EntradaIa): SessaoIa {
  const contents: Conteudo[] = e.historico.map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content }] }));
  if (e.anexos?.length) contents.at(-1)?.parts.unshift(...e.anexos.map((a) => ({ inlineData: { mimeType: a.mime, data: a.base64 } })));
  return {
    async rodada(resultados: ResultadoChamada[] | null, prazoMs: number): Promise<Rodada> {
      if (resultados) contents.push({ role: "user", parts: resultados.map((r) => ({ functionResponse: { ...(r.id ? { id: r.id } : {}), name: r.nome, response: r.erro ? { error: r.texto } : { result: r.texto } } })) });
      const r = await pedir<Resposta>(ia.chave, `models/${encodeURIComponent(ia.modelo)}:generateContent`, prazoMs, {
        systemInstruction: { parts: [{ text: e.estavel }, { text: e.variavel }] },
        contents,
        tools: [{ functionDeclarations: e.ferramentas.map((f) => ({ name: f.name, description: f.description, parametersJsonSchema: simplificar(f.input_schema) })) }],
        generationConfig: { maxOutputTokens: 8000 },
      });
      const c = r.candidates?.[0];
      if (!c?.content?.parts || c.finishReason !== "STOP") throw new ErroIa(`O Gemini parou por ${c?.finishReason ?? r.promptFeedback?.blockReason ?? "resposta vazia"}.`);
      const chamadas = c.content.parts.flatMap((p) => (p.functionCall ? [{ id: p.functionCall.id ?? "", nome: p.functionCall.name, args: p.functionCall.args ?? {} }] : []));
      if (!chamadas.length) return { texto: c.content.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(""), chamadas: null };
      contents.push({ ...c.content, role: "model" }); // devolvido intacto: as assinaturas de raciocínio são obrigatórias
      return { texto: null, chamadas };
    },
  };
}

const NAO_CONVERSA = /image|tts|live|audio|embedding|robotics|computer|omni|veo|lyria/;

export async function modelosGemini(chave: string): Promise<ModeloIa[]> {
  const r: ModeloIa[] = [];
  let pagina = "";
  for (let i = 0; i < 5; i++) {
    const l = await pedir<{ models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[]; nextPageToken?: string }>(chave, `models?pageSize=1000${pagina ? `&pageToken=${encodeURIComponent(pagina)}` : ""}`, 15_000);
    for (const m of l.models ?? []) {
      const id = m.name.replace(/^models\//, "");
      if (id.startsWith("gemini-") && m.supportedGenerationMethods?.includes("generateContent") && !NAO_CONVERSA.test(id)) r.push({ id, nome: m.displayName || id });
    }
    if (!l.nextPageToken) break;
    pagina = l.nextPageToken;
  }
  return r;
}
