import "server-only";
import sharp from "sharp";
import { ErroIa, limiteGemini } from "@/modules/agente/ia";
import { SEGUNDOS_VIDEO, type Formato } from "./tipos";

/** Geração de imagem e vídeo no Gemini (Interactions API). Chamadas pagas: nunca repete sozinha. */
const HOST = "https://generativelanguage.googleapis.com";
type Gerado = Exclude<Formato, "carrossel">;
const MODELO: Record<Gerado, string> = { imagem: "gemini-nano-banana-3", reel: "gemini-omni-1.2-flash" };
const PRAZO_MS = 280_000;
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Bloco = { type?: string; data?: string; uri?: string };
type Interacao = { status?: string; steps?: { type?: string; content?: Bloco[] }[] };

export async function gerarMidia(chave: string, formato: Gerado, pedido: string, espera = 5_000): Promise<Buffer> {
  const fim = Date.now() + PRAZO_MS;
  const cabecalhos = { "x-goog-api-key": chave, "Api-Revision": "2026-05-20" };
  const chamar = async (url: string, init: RequestInit = {}) => {
    let r: Response;
    try {
      r = await fetch(url, { ...init, headers: { ...cabecalhos, ...init.headers }, cache: "no-store", signal: AbortSignal.timeout(Math.max(1_000, fim - Date.now())) });
    } catch {
      throw new ErroIa("O gerador de imagem e vídeo do Gemini demorou demais ou está fora do ar.");
    }
    if (r.ok) return r;
    const corpo = await r.text().catch(() => "");
    if (r.status === 429) throw new ErroIa(limiteGemini(corpo).mensagem, 429);
    if (r.status === 401 || r.status === 403 || corpo.includes("API_KEY_INVALID")) throw new ErroIa("O Gemini recusou a chave. Imagem e vídeo exigem conta com pagamento ativo no Google AI Studio.", r.status);
    if (r.status === 404) throw new ErroIa("O gerador de imagem ou vídeo não está disponível para esta conta do Gemini.", 404);
    throw new ErroIa(`O gerador do Gemini recusou o pedido (erro ${r.status}).`, r.status);
  };

  const r = await chamar(`${HOST}/v1beta/interactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODELO[formato],
      input: `${pedido}\n\nNo text, letters, captions, logos or watermarks.${formato === "reel" ? " No speech or voice-over." : ""}`,
      // vídeo passa de 4 MB: vem por endereço, que exige store
      response_format: formato === "reel" ? { type: "video", aspect_ratio: "9:16", duration: `${SEGUNDOS_VIDEO}s`, delivery: "uri" } : { type: "image", mime_type: "image/jpeg", aspect_ratio: "4:5", image_size: "2K" },
      ...(formato === "imagem" ? { store: false } : {}),
    }),
  });
  const tipo = formato === "reel" ? "video" : "image";
  const bloco = ((await r.json()) as Interacao).steps?.filter((s) => s.type === "model_output").flatMap((s) => s.content ?? []).filter((b) => b.type === tipo).at(-1);
  if (bloco?.data) return Buffer.from(bloco.data, "base64");
  const id = /\/files\/([A-Za-z0-9_-]+)/.exec(bloco?.uri ?? "")?.[1]; // só o id: a chave nunca vai para outro endereço
  if (!id) throw new ErroIa("O Gemini não gerou a mídia (o pedido pode ter sido barrado pelo filtro de segurança).");

  for (;;) {
    const { state } = (await (await chamar(`${HOST}/v1beta/files/${id}`)).json()) as { state?: string };
    if (state === "ACTIVE") break;
    if (state === "FAILED" || Date.now() + espera > fim) throw new ErroIa("O Gemini não conseguiu terminar o vídeo.");
    await dormir(espera);
  }
  return Buffer.from(await (await chamar(`${HOST}/v1beta/files/${id}:download?alt=media`)).arrayBuffer());
}

/** Tamanho que as duas IAs enxergam bem, sem os dados da câmera. */
export const reduzirParaIa = (dados: Buffer): Promise<Buffer> =>
  sharp(dados, { limitInputPixels: 100_000_000 }).rotate().resize(1568, 1568, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).toColourspace("srgb").jpeg({ quality: 85 }).toBuffer();

/** O Instagram só aceita JPEG de até 8 MB, entre 4:5 e 1,91:1. A imagem do gerador sai um pouco fora disso. */
export async function normalizarImagem(dados: Buffer): Promise<Buffer> {
  const img = sharp(dados, { limitInputPixels: 100_000_000 }).rotate(); // aplica a orientação da foto e descarta os metadados (GPS)
  const m = await sharp(dados).metadata();
  const deitada = (m.orientation ?? 1) >= 5;
  const [l, a] = deitada ? [m.height ?? 1, m.width ?? 1] : [m.width ?? 1, m.height ?? 1];
  const proporcao = Math.min(1.91, Math.max(0.8, l / a));
  // arredonda para DENTRO da faixa aceita
  const altura = proporcao >= 1.91 ? 566 : Math.min(1350, Math.floor(1080 / proporcao));
  return img.resize(1080, altura, { fit: "cover" }).flatten({ background: "#ffffff" }).toColourspace("srgb").jpeg({ quality: 88 }).toBuffer();
}
