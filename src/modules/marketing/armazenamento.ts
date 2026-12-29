import "server-only";
import { randomUUID } from "node:crypto";
import { criarClienteAdmin } from "@/lib/supabase/admin";

/** Bucket privado, criado no primeiro uso. O Instagram e o painel leem por endereço assinado que vence em 1 hora. */
const BUCKET = "marketing";
const bucket = () => criarClienteAdmin().storage.from(BUCKET);

async function comBucket<T>(fn: () => Promise<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  let r = await fn();
  if (r.error && /bucket not found|related resource does not exist/i.test(r.error.message)) {
    const criado = await criarClienteAdmin().storage.createBucket(BUCKET, { public: false });
    if (criado.error && !/already exists/i.test(criado.error.message)) throw new Error(criado.error.message);
    r = await fn();
  }
  if (r.error || !r.data) throw new Error(r.error?.message ?? "armazenamento sem resposta");
  return r.data;
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "video/mp4": "mp4", "video/quicktime": "mov" };
export const novoCaminho = (clinicaId: string, postId: string, mime?: string) => `${clinicaId}/${postId}/${randomUUID()}${mime ? `.${EXT[mime]}` : ""}`;

export async function guardar(clinicaId: string, postId: string, mime: string, dados: Buffer): Promise<string> {
  const caminho = novoCaminho(clinicaId, postId, mime);
  await comBucket(() => bucket().upload(caminho, dados, { contentType: mime }));
  return caminho;
}

/** O navegador envia direto para o armazenamento: vídeo não passa pelo limite de corpo do servidor. */
export const enderecoDeEnvio = async (caminho: string): Promise<string> => (await comBucket(() => bucket().createSignedUploadUrl(caminho))).signedUrl;

export async function enderecoDeLeitura(caminho: string, segundos = 3600, baixarComo?: string): Promise<string> {
  return (await comBucket(() => bucket().createSignedUrl(caminho, segundos, baixarComo ? { download: baixarComo } : undefined))).signedUrl;
}

export async function enderecosDeLeitura(caminhos: string[]): Promise<Record<string, string>> {
  if (!caminhos.length) return {};
  const { data } = await bucket().createSignedUrls(caminhos, 3600); // sem prévia não pode derrubar a página
  return Object.fromEntries((data ?? []).flatMap((x) => (x.path && x.signedUrl ? [[x.path, x.signedUrl]] : [])));
}

export async function baixar(caminho: string): Promise<Buffer> {
  return Buffer.from(await (await comBucket(() => bucket().download(caminho))).arrayBuffer());
}

/** Começo do arquivo e tamanho total, sem trazer o vídeo inteiro para a memória. */
export async function espiar(caminho: string): Promise<{ inicio: Uint8Array; tamanho: number }> {
  const r = await fetch(await enderecoDeLeitura(caminho, 60), { headers: { Range: "bytes=0-63" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
  const total = /\/(\d+)$/.exec(r.headers.get("content-range") ?? "")?.[1] ?? (r.status === 200 ? r.headers.get("content-length") : null);
  const leitor = r.body?.getReader();
  const primeiro = r.ok ? (await leitor?.read())?.value : undefined;
  await leitor?.cancel().catch(() => undefined);
  if (!primeiro || !total) throw new Error("arquivo não encontrado no armazenamento");
  return { inicio: primeiro.subarray(0, 64), tamanho: Number(total) };
}

export async function apagar(caminhos: (string | null | undefined)[]): Promise<void> {
  const lista = caminhos.filter((x): x is string => Boolean(x));
  if (lista.length) await bucket().remove(lista).catch(() => undefined);
}
