import { NextResponse } from "next/server";
import { obterPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { gerarCsv } from "@/modules/crm/csv";
import { periodoDoRelatorio } from "@/modules/crm/relatorios";

export const dynamic = "force-dynamic";

/** CSV dos relatórios. Mesma regra da página: a RLS de quem pede decide o que aparece. */
export async function GET(request: Request) {
  const perfil = await obterPerfil();
  if (!perfil || !["admin", "atendente", "profissional"].includes(perfil.papel)) return new NextResponse("Sem permissão", { status: 403 });
  const url = new URL(request.url);
  const tipo = url.searchParams.get("tipo");
  // funil e origem são da operação da clínica (a página também os esconde do profissional)
  if (perfil.papel === "profissional" && tipo !== "confirmacao") return new NextResponse("Sem permissão", { status: 403 });
  const { de, ate } = periodoDoRelatorio(url.searchParams.get("de") ?? undefined, url.searchParams.get("ate") ?? undefined, perfil.fusoHorario);
  const supabase = await criarClienteServidor();

  let linhas: unknown[][];
  if (tipo === "confirmacao") {
    const { data, error } = await supabase.rpc("relatorio_confirmacao", { p_de: de, p_ate: ate });
    if (error) return new NextResponse("Não foi possível gerar o relatório.", { status: 500 });
    linhas = [["servico", "profissional", "agendados", "confirmados", "concluidos", "faltas", "cancelados"],
      ...((data ?? []) as Record<string, unknown>[]).map((r) => [r.servico, r.profissional, r.total, r.confirmados, r.concluidos, r.faltas, r.cancelados])];
  } else if (tipo === "origem") {
    const { data, error } = await supabase.rpc("relatorio_origem", { p_de: de, p_ate: ate });
    if (error) return new NextResponse("Não foi possível gerar o relatório.", { status: 500 });
    linhas = [["origem", "clientes"], ...((data ?? []) as { origem: string; total: number }[]).map((r) => [r.origem, r.total])];
  } else if (tipo === "funil") {
    const { data, error } = await supabase.rpc("relatorio_funil");
    if (error) return new NextResponse("Não foi possível gerar o relatório.", { status: 500 });
    linhas = [["etapa", "clientes"], ...((data ?? []) as { nome: string; total: number }[]).map((r) => [r.nome, r.total])];
  } else {
    return new NextResponse("Tipo de relatório inválido", { status: 400 });
  }
  return new NextResponse(gerarCsv(linhas), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="relatorio-${tipo}.csv"`, "Cache-Control": "no-store" },
  });
}
