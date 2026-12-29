import { Trash2 } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Button } from "@/components/ui/button";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { removerRegra } from "@/modules/lembretes/actions";
import { rotuloAntecedencia } from "@/modules/lembretes/schema";
import { MODELO_PADRAO } from "@/modules/lembretes/utils";
import { FormConfig, type ConfigLembretes } from "./form-config";
import { FormModelo } from "./form-modelo";
import { FormRegra } from "./form-regra";

export const metadata = { title: "Lembretes automáticos" };

export default async function ConfigLembretesPage({ searchParams }: { searchParams: Promise<{ salvo?: string }> }) {
  await exigirPerfil(PODE_ADMINISTRAR);
  const { salvo } = await searchParams;
  const supabase = await criarClienteServidor();
  const [cfg, regras, modelos, servicos] = await Promise.all([
    supabase.from("config_lembretes").select("ativo, silencioso_inicio, silencioso_fim, pesquisa_dias").maybeSingle(),
    supabase.from("regras_lembrete").select("id, servico_id, antecedencia_min, servicos(nome)").order("antecedencia_min", { ascending: false }),
    supabase.from("templates_mensagem").select("tipo, corpo"),
    supabase.from("servicos").select("id, nome").eq("ativo", true).order("nome"),
  ]);
  const c = cfg.data as { ativo: boolean; silencioso_inicio: string; silencioso_fim: string; pesquisa_dias: number | null } | null;
  const config: ConfigLembretes = {
    ativo: c?.ativo ?? false,
    silencioso_inicio: (c?.silencioso_inicio ?? "21:00").slice(0, 5),
    silencioso_fim: (c?.silencioso_fim ?? "07:00").slice(0, 5),
    pesquisa_dias: c?.pesquisa_dias ?? null,
  };
  const lista = (regras.data ?? []) as unknown as { id: string; servico_id: string | null; antecedencia_min: number; servicos: { nome: string } | null }[];
  const corpo = (t: "lembrete" | "pesquisa") => (modelos.data ?? []).find((m: { tipo: string }) => m.tipo === t)?.corpo ?? MODELO_PADRAO[t];

  return (
    <>
      <CabecalhoPagina titulo="Lembretes automáticos" descricao="Mensagens de WhatsApp antes da consulta, com resposta 1 (confirmar), 2 (remarcar) ou 3 (cancelar)." />
      <AvisoSalvo mostrar={salvo === "1"} />
      <div className="max-w-3xl space-y-8">
        <FormConfig config={config} />

        <section className="space-y-3 rounded-lg border p-4">
          <h2 className="text-base font-semibold">Quando enviar</h2>
          <p className="text-sm text-muted-foreground">Se um serviço tiver regras próprias, elas valem no lugar das regras da clínica inteira.</p>
          {lista.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma regra: nenhum lembrete será enviado.</p>
          ) : (
            <ul className="divide-y text-sm">
              {lista.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 py-2">
                  <span>
                    <strong>{rotuloAntecedencia(r.antecedencia_min)}</strong>
                    <span className="text-muted-foreground"> · {r.servicos?.nome ? `só ${r.servicos.nome}` : "toda a clínica"}</span>
                  </span>
                  <form action={removerRegra.bind(null, r.id)}>
                    <Button type="submit" variant="ghost" size="icon-sm" aria-label="Remover regra"><Trash2 /></Button>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <FormRegra servicos={servicos.data ?? []} />
        </section>

        <section className="space-y-4">
          <h2 className="text-base font-semibold">Modelos de mensagem</h2>
          <p className="text-sm text-muted-foreground">
            A conexão com o WhatsApp não é oficial: evite textos de propaganda e respeite o horário silencioso para não arriscar bloqueio do número.
            {" "}A variável <code className="rounded bg-muted px-1">{"{link_pagamento}"}</code> fica vazia até o módulo financeiro existir.
          </p>
          <FormModelo tipo="lembrete" titulo="Lembrete de consulta" corpo={corpo("lembrete")} />
          <FormModelo tipo="pesquisa" titulo="Pesquisa de satisfação" corpo={corpo("pesquisa")} />
        </section>
      </div>
    </>
  );
}
