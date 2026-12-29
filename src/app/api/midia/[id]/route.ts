import { NextResponse } from "next/server";
import { z } from "zod";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { obterPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { COLUNAS_MIDIA, obterArquivo, type LinhaMidia } from "@/modules/conversas/midia";

/** Em partes: a Vercel recusa resposta inteira acima de 4,5 MB, mas não limita a que vai aos poucos. */
function emPartes(dados: Buffer): ReadableStream<Uint8Array> {
  let de = 0;
  return new ReadableStream({
    pull(c) {
      if (de >= dados.length) return c.close();
      c.enqueue(new Uint8Array(dados.subarray(de, (de += 256 * 1024))));
    },
  });
}

/** Imagem, áudio ou PDF de uma conversa. A leitura passa pela RLS: só a equipe da própria clínica. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const perfil = await obterPerfil();
  if (!perfil || !PODE_EDITAR_CLIENTES.includes(perfil.papel)) return new NextResponse("Sem permissão", { status: 403 });
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return new NextResponse("Arquivo inválido", { status: 400 });
  const { data } = await (await criarClienteServidor()).from("mensagens").select(COLUNAS_MIDIA).eq("id", id).maybeSingle();
  const linha = data as LinhaMidia | null;
  if (!linha?.midia_mime) return new NextResponse("Arquivo não encontrado", { status: 404 });

  let dados: Buffer;
  try {
    dados = await obterArquivo(linha);
  } catch (e) {
    console.error("[midia] abrir:", e instanceof Error ? e.message : "erro");
    return new NextResponse("Arquivo indisponível. Confira se o WhatsApp está conectado ou veja no celular.", { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }

  const cabecalhos: Record<string, string> = {
    "Content-Type": linha.midia_mime, // o banco só aceita imagem, áudio e PDF
    "Content-Disposition": "inline",
    "Cache-Control": "private, max-age=600",
    "Accept-Ranges": "bytes",
  };
  // o player de áudio pede o arquivo em partes para poder avançar
  const faixa = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (faixa && (faixa[1] || faixa[2])) {
    const total = dados.length;
    const inicio = faixa[1] ? Number(faixa[1]) : Math.max(0, total - Number(faixa[2]));
    const fim = faixa[1] && faixa[2] ? Math.min(Number(faixa[2]), total - 1) : total - 1;
    if (inicio > fim) return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
    return new NextResponse(emPartes(dados.subarray(inicio, fim + 1)), { status: 206, headers: { ...cabecalhos, "Content-Range": `bytes ${inicio}-${fim}/${total}` } });
  }
  return new NextResponse(emPartes(dados), { headers: cabecalhos });
}
