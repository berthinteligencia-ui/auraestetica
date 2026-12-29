import { NextResponse } from "next/server";
import { z } from "zod";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { obterPerfil } from "@/lib/auth/sessao";
import { MAX_ENVIO_BYTES, nomePdf, reconhecer } from "@/modules/conversas/arquivo";
import { citavel } from "@/modules/conversas/citavel";
import { enviarArquivoDaEquipe } from "@/modules/conversas/envio";
import { consumirProvisorio } from "@/modules/conversas/midia";

const falha = (erro: string, status: number) => NextResponse.json({ ok: false, erro }, { status });
const GRANDE = "O arquivo passa de 16 MB, o limite para envio.";

/** Envia imagem, PDF ou áudio ao cliente. É rota (e não ação) por causa do tamanho do corpo. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // ações do Next conferem a origem sozinhas; rotas, não
  const origem = req.headers.get("origin");
  if (!origem || !URL.canParse(origem) || new URL(origem).host !== (req.headers.get("x-forwarded-host") ?? req.headers.get("host"))) return falha("Origem inválida.", 403);
  const perfil = await obterPerfil();
  if (!perfil || !PODE_EDITAR_CLIENTES.includes(perfil.papel)) return falha("Você não tem permissão para esta ação.", 403);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return falha("Conversa inválida.", 400);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_ENVIO_BYTES + 100_000) return falha(GRANDE, 413);

  const form = await req.formData().catch(() => null);
  const arquivo = form?.get("arquivo");
  const provisorio = form?.get("caminho"); // arquivo grande, que já foi para o armazenamento
  if (typeof provisorio !== "string" && (!(arquivo instanceof File) || !arquivo.size)) return falha("Escolha um arquivo.", 400);
  if (arquivo instanceof File && arquivo.size > MAX_ENVIO_BYTES) return falha(GRANDE, 413);
  const legenda = String(form?.get("legenda") ?? "").trim();
  if (legenda.length > 1000) return falha("A legenda pode ter no máximo 1.000 caracteres.", 400);
  let dados: Buffer | null;
  try {
    dados = arquivo instanceof File ? Buffer.from(await arquivo.arrayBuffer()) : await consumirProvisorio(perfil.clinicaId, id, String(provisorio), MAX_ENVIO_BYTES);
  } catch (e) {
    console.error("[conversas] arquivo grande:", e instanceof Error ? e.message.slice(0, 200) : "erro");
    return falha("Não foi possível ler o arquivo enviado. Tente de novo.", 502);
  }
  if (!dados) return falha("O arquivo não chegou inteiro ou passa de 16 MB. Tente de novo.", 400);
  const nome = arquivo instanceof File ? arquivo.name : String(form?.get("nome") ?? "");
  const tipo = reconhecer(dados, arquivo instanceof File ? arquivo.type : String(form?.get("mime") ?? ""));
  if (!tipo) return falha("Formato não aceito. Envie imagem JPG ou PNG, PDF, ou áudio MP3, M4A, AAC, AMR ou OGG (Opus).", 415);

  const resposta = await citavel(id, form?.get("resposta"));
  const r = await enviarArquivoDaEquipe(perfil, id, { dados, tipo, nome: tipo.classe === "documento" ? nomePdf(nome) : "", legenda }, { resposta });
  return r.ok ? NextResponse.json({ ok: true }) : falha(r.erro ?? "Não foi possível enviar o arquivo.", r.recusado ? 400 : 502);
}
