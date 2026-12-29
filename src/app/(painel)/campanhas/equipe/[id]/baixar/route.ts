import { NextResponse } from "next/server";
import { z } from "zod";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { obterPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { enderecoDeLeitura } from "@/modules/marketing/armazenamento";
import { arquivosParaBaixar, type Post } from "@/modules/marketing/tipos";

export const dynamic = "force-dynamic";

/** Baixa a imagem, o vídeo ou uma página do carrossel (?pagina=1…). O RLS limita à própria clínica. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const perfil = await obterPerfil();
  if (!perfil || !PODE_EDITAR_CLIENTES.includes(perfil.papel)) return new NextResponse("Sem permissão", { status: 403 });
  const { id } = await params;
  const naoAchou = () => new NextResponse("Arquivo não encontrado.", { status: 404 });
  if (!z.uuid().safeParse(id).success) return naoAchou();
  const { data } = await (await criarClienteServidor()).from("marketing_posts").select("*").eq("id", id).neq("status", "descartado").maybeSingle();
  const arquivos = data ? arquivosParaBaixar(data as Post) : [];
  const pagina = Number(new URL(request.url).searchParams.get("pagina") ?? 1);
  const caminho = arquivos[pagina - 1];
  if (!caminho) return naoAchou();

  try {
    // só o começo tem prazo: um vídeo pode demorar para descer em internet lenta
    const r = await fetch(await enderecoDeLeitura(caminho, 300), { cache: "no-store", signal: request.signal });
    if (!r.ok || !r.body) return naoAchou();
    const tema = (data as Post).tema.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60).replace(/-$/, "") || "post";
    const nome = `${tema}${arquivos.length > 1 ? `-${String(pagina).padStart(2, "0")}` : ""}.${caminho.split(".").pop()}`;
    const tamanho = r.headers.get("content-length");
    return new NextResponse(r.body, {
      headers: { "Content-Type": (data as Post).midia_mime ?? "application/octet-stream", "Content-Disposition": `attachment; filename="${nome}"`, "Cache-Control": "private, no-store", ...(tamanho ? { "Content-Length": tamanho } : {}) },
    });
  } catch (e) {
    console.error("[marketing] baixar:", e instanceof Error ? e.message.slice(0, 200) : "erro");
    return new NextResponse("Não foi possível baixar agora. Tente de novo.", { status: 502 });
  }
}
