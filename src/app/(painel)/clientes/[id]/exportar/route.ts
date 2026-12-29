import { NextResponse } from "next/server";
import { z } from "zod";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { obterPerfil } from "@/lib/auth/sessao";
import { decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteServidor } from "@/lib/supabase/server";

type LinhaMensagem = { autor: string; texto_cifrado: string; created_at: string };

/** O banco devolve no máximo 1.000 linhas por consulta: lê em páginas para o arquivo sair completo. */
async function todasAsMensagens(supabase: Awaited<ReturnType<typeof criarClienteServidor>>, clienteId: string): Promise<LinhaMensagem[]> {
  const { data: conversa } = await supabase.from("conversas").select("id").eq("cliente_id", clienteId).maybeSingle();
  const todas: LinhaMensagem[] = [];
  if (!conversa) return todas;
  for (let de = 0; ; de += 1000) {
    const { data, error } = await supabase.from("mensagens").select("autor, texto_cifrado, created_at").eq("conversa_id", conversa.id).order("created_at").order("id").range(de, de + 999);
    if (error) throw new Error(error.message);
    todas.push(...((data ?? []) as LinhaMensagem[]));
    if ((data ?? []).length < 1000) return todas;
  }
}

/** Direito de portabilidade (LGPD): exporta todos os dados do cliente em JSON e registra o evento. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const perfil = await obterPerfil();
  if (!perfil || !PODE_EDITAR_CLIENTES.includes(perfil.papel)) return new NextResponse("Sem permissão", { status: 403 });
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return new NextResponse("Cliente inválido", { status: 400 });

  const supabase = await criarClienteServidor();
  const { data: cliente } = await supabase.from("clientes").select("*").eq("id", id).maybeSingle();
  if (!cliente || cliente.anonimizado_em) return new NextResponse("Cliente não encontrado", { status: 404 });

  const [consent, notas, tags, mensagens] = await Promise.all([
    supabase.from("consentimentos").select("tipo, concedido, canal, versao_termo, created_at").eq("cliente_id", id).order("created_at"),
    supabase.from("cliente_notas").select("autor_tipo, texto_cifrado, created_at").eq("cliente_id", id).order("created_at"),
    supabase.from("cliente_tags").select("tags(nome)").eq("cliente_id", id),
    todasAsMensagens(supabase, id),
  ]);

  const seguro = (v: string | null) => {
    if (!v) return null;
    try {
      return decifrar(v);
    } catch {
      return null;
    }
  };

  // cpf_cifrado/cpf_hash viram undefined (omitidos no JSON); o CPF vai em claro no campo "cpf"
  const resto = { ...cliente, cpf_cifrado: undefined, cpf_hash: undefined };
  const corpo = {
    exportado_em: new Date().toISOString(),
    cliente: { ...resto, cpf: seguro(cliente.cpf_cifrado) },
    tags: ((tags.data ?? []) as unknown as { tags: { nome: string } | null }[]).map((t) => t.tags?.nome),
    consentimentos: consent.data ?? [],
    notas: (notas.data ?? []).map((n: { autor_tipo: string; texto_cifrado: string; created_at: string }) => ({
      autor_tipo: n.autor_tipo,
      texto: seguro(n.texto_cifrado),
      criada_em: n.created_at,
    })),
    mensagens_whatsapp: mensagens.map((m) => ({ autor: m.autor, texto: seguro(m.texto_cifrado), enviada_em: m.created_at })),
  };

  await supabase.rpc("registrar_evento", { p_acao: "EXPORTACAO", p_tabela: "clientes", p_registro_id: id });

  return new NextResponse(JSON.stringify(corpo, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="cliente-${id}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
