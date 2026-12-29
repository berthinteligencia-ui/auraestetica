import { NextResponse } from "next/server";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { obterPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { gerarCsv } from "@/modules/crm/csv";

export const dynamic = "force-dynamic";

const LIMITE = 10_000;
const TAMANHO_PAGINA = 500;

/**
 * Exportação da base de clientes (só administrador). Minimização de dados: CPF, data de nascimento
 * e notas NÃO saem. Todas as células passam pela defesa contra injeção de fórmulas. O evento é auditado.
 */
export async function GET() {
  const perfil = await obterPerfil();
  if (!perfil || !PODE_ADMINISTRAR.includes(perfil.papel)) return new NextResponse("Sem permissão", { status: 403 });

  const supabase = await criarClienteServidor();
  // o PostgREST limita cada resposta (max-rows, 1000 por padrão): pagina até o teto de LIMITE
  const dados: unknown[] = [];
  for (let de = 0; de < LIMITE; de += TAMANHO_PAGINA) {
    const { data, error } = await supabase
      .from("clientes")
      .select("nome, telefone_e164, email, origem, status, marketing_opt_out, created_at, etapas_funil(nome), cliente_tags(tags(nome))")
      .is("anonimizado_em", null)
      .order("nome")
      .order("id")
      .range(de, de + TAMANHO_PAGINA - 1);
    if (error) return new NextResponse("Não foi possível exportar.", { status: 500 });
    dados.push(...(data ?? []));
    if ((data ?? []).length < TAMANHO_PAGINA) break;
  }

  type Linha = { nome: string; telefone_e164: string; email: string | null; origem: string | null; status: string; marketing_opt_out: boolean; created_at: string; etapas_funil: { nome: string } | null; cliente_tags: { tags: { nome: string } | null }[] };
  const linhas = (dados as Linha[]).map((c) => [
    c.nome,
    c.telefone_e164.replace(/^\+/, ""), // só dígitos: um "+" inicial seria tratado como fórmula
    c.email ?? "",
    c.origem ?? "",
    c.status,
    c.etapas_funil?.nome ?? "",
    c.cliente_tags.map((t) => t.tags?.nome).filter(Boolean).join(" | "),
    c.marketing_opt_out ? "sim" : "não",
    c.created_at.slice(0, 10),
  ]);

  await supabase.rpc("registrar_evento", { p_acao: "EXPORTACAO", p_tabela: "clientes", p_registro_id: null });

  const csv = gerarCsv([["nome", "telefone", "email", "origem", "status", "etapa_funil", "tags", "opt_out_marketing", "cadastrado_em"], ...linhas]);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="clientes.csv"',
      "Cache-Control": "no-store",
    },
  });
}
