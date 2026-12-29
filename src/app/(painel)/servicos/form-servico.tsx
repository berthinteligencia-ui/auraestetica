"use client";

import Link from "next/link";
import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, CampoTexto, Selecao } from "@/components/forms/campos";
import { buttonVariants } from "@/components/ui/button";
import type { EstadoAcao } from "@/lib/acoes";
import { centavosParaReais } from "@/lib/formatos/dinheiro";

export type ServicoForm = {
  nome: string;
  descricao: string | null;
  duracao_min: number;
  intervalo_apos_min: number;
  preco_centavos: number;
  exige_sinal: boolean;
  sinal_tipo: "percentual" | "valor" | null;
  sinal_percentual: number | null;
  sinal_centavos: number | null;
  orientacoes_preparo: string | null;
  ativo: boolean;
};

function valorSinal(s?: ServicoForm): string {
  if (!s) return "";
  if (s.sinal_tipo === "percentual" && s.sinal_percentual !== null) return String(Number(s.sinal_percentual)).replace(".", ",");
  if (s.sinal_tipo === "valor" && s.sinal_centavos !== null) return centavosParaReais(s.sinal_centavos);
  return "";
}

export function FormServico({
  acao,
  servico,
  profissionais,
  selecionados,
}: {
  acao: (estado: EstadoAcao, fd: FormData) => Promise<EstadoAcao>;
  servico?: ServicoForm;
  profissionais: { id: string; nome: string }[];
  selecionados: string[];
}) {
  const [estado, enviar] = useActionState(acao, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  const marcadosAposErro = v ? new Set<string>(estado.valores?.["_profissionais"]?.split(",") ?? []) : new Set(selecionados);

  return (
    <form action={enviar} className="max-w-2xl space-y-5">
      <AlertaForm estado={estado} />
      <Campo name="nome" label="Nome do serviço" defaultValue={v?.nome ?? servico?.nome} erro={e.nome} required />
      <CampoTexto name="descricao" label="Descrição" rows={2} defaultValue={v?.descricao ?? servico?.descricao ?? ""} erro={e.descricao} />

      <div className="grid gap-4 sm:grid-cols-3">
        <Campo name="duracao_min" label="Duração (min)" type="number" inputMode="numeric" min={5} defaultValue={v?.duracao_min ?? servico?.duracao_min ?? 30} erro={e.duracao_min} required />
        <Campo name="intervalo_apos_min" label="Intervalo após (min)" type="number" inputMode="numeric" min={0} defaultValue={v?.intervalo_apos_min ?? servico?.intervalo_apos_min ?? 0} erro={e.intervalo_apos_min} dica="Tempo de limpeza/preparo" />
        <Campo name="preco" label="Preço (R$)" inputMode="decimal" defaultValue={v?.preco ?? (servico ? centavosParaReais(servico.preco_centavos) : "")} erro={e.preco} placeholder="150,00" required />
      </div>

      <fieldset className="space-y-3 rounded-lg border p-4">
        <legend className="px-1 text-sm font-medium">Sinal / entrada</legend>
        <CampoCheck name="exige_sinal" label="Exigir sinal para confirmar o agendamento" defaultChecked={v ? v.exige_sinal === "on" : servico?.exige_sinal} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Selecao name="sinal_tipo" label="Tipo" defaultValue={v?.sinal_tipo ?? servico?.sinal_tipo ?? ""} erro={e.sinal_tipo}>
            <option value="">—</option>
            <option value="percentual">Percentual do preço (%)</option>
            <option value="valor">Valor fixo (R$)</option>
          </Selecao>
          <Campo name="sinal_valor" label="Valor / percentual" inputMode="decimal" defaultValue={v?.sinal_valor ?? valorSinal(servico)} erro={e.sinal_valor} />
        </div>
      </fieldset>

      <CampoTexto name="orientacoes_preparo" label="Orientações de preparo" rows={3} defaultValue={v?.orientacoes_preparo ?? servico?.orientacoes_preparo ?? ""} erro={e.orientacoes_preparo} dica="Enviado ao cliente nos lembretes (ex.: jejum, chegar 10 min antes)." />

      <fieldset className="space-y-2 rounded-lg border p-4">
        <legend className="px-1 text-sm font-medium">Profissionais habilitados</legend>
        {profissionais.length === 0 && <p className="text-sm text-muted-foreground">Cadastre profissionais primeiro.</p>}
        {profissionais.map((p) => (
          <label key={p.id} className="flex items-center gap-2.5 text-sm">
            <input type="checkbox" name="profissionais" value={p.id} defaultChecked={marcadosAposErro.has(p.id)} className="size-4 rounded border-input" />
            {p.nome}
          </label>
        ))}
      </fieldset>

      <CampoCheck name="ativo" label="Serviço ativo (aparece para agendamento)" defaultChecked={v ? v.ativo === "on" : (servico?.ativo ?? true)} />

      <div className="flex gap-2">
        <BotaoEnviar>Salvar</BotaoEnviar>
        <Link href="/servicos" className={buttonVariants({ variant: "outline" })}>Cancelar</Link>
      </div>
    </form>
  );
}
