"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, Selecao } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { adicionarRegra } from "@/modules/lembretes/actions";

export function FormRegra({ servicos }: { servicos: { id: string; nome: string }[] }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(adicionarRegra, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="space-y-3 border-t pt-4">
      <AlertaForm estado={estado} />
      <div className="grid gap-3 sm:grid-cols-[1fr_7rem_8rem_auto] sm:items-end">
        <Selecao name="servico_id" label="Vale para" defaultValue={v?.servico_id ?? ""}>
          <option value="">Toda a clínica</option>
          {servicos.map((s) => <option key={s.id} value={s.id}>Só: {s.nome}</option>)}
        </Selecao>
        <Campo name="valor" label="Antecedência" type="number" inputMode="numeric" min={1} defaultValue={v?.valor ?? "24"} erro={e.valor} required />
        <Selecao name="unidade" label="Unidade" defaultValue={v?.unidade ?? "horas"}>
          <option value="minutos">minutos</option>
          <option value="horas">horas</option>
          <option value="dias">dias</option>
        </Selecao>
        <BotaoEnviar>Adicionar</BotaoEnviar>
      </div>
    </form>
  );
}
