"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, Selecao } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { adicionarEspera } from "@/modules/agenda/actions";

export function FormEspera({ servicos, profissionais }: { servicos: { id: string; nome: string }[]; profissionais: { id: string; nome: string }[] }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(adicionarEspera, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="max-w-2xl space-y-4 rounded-lg border p-4">
      <AlertaForm estado={estado} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="telefone" label="Telefone do cliente" type="tel" inputMode="tel" placeholder="(11) 99999-0001" defaultValue={v?.telefone} erro={e.telefone} required />
        <Selecao name="servico_id" label="Serviço" defaultValue={v?.servico_id ?? ""} erro={e.servico_id} required>
          <option value="" disabled>Selecione…</option>
          {servicos.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}
        </Selecao>
        <Selecao name="profissional_id" label="Profissional" defaultValue={v?.profissional_id ?? ""} erro={e.profissional_id}>
          <option value="">Qualquer</option>
          {profissionais.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
        </Selecao>
        <Selecao name="periodo" label="Período preferido" defaultValue={v?.periodo ?? "qualquer"}>
          <option value="qualquer">Qualquer</option>
          <option value="manha">Manhã</option>
          <option value="tarde">Tarde</option>
        </Selecao>
        <Campo name="data_de" label="A partir de" type="date" defaultValue={v?.data_de} erro={e.data_de} />
        <Campo name="data_ate" label="Até" type="date" defaultValue={v?.data_ate} erro={e.data_ate} />
      </div>
      <Campo name="observacao" label="Observação" maxLength={300} defaultValue={v?.observacao} erro={e.observacao} />
      <BotaoEnviar>Adicionar à lista</BotaoEnviar>
    </form>
  );
}
