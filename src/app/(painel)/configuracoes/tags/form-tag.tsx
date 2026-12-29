"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, Selecao } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { criarTag } from "@/modules/crm/actions";

export function FormTag() {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(criarTag, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="space-y-3">
      <AlertaForm estado={estado} />
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem_11rem_auto] sm:items-end">
        <Campo name="nome" label="Nome da tag" maxLength={40} defaultValue={v?.nome ?? ""} erro={e.nome} required />
        <Campo name="cor" label="Cor" type="color" defaultValue={v?.cor || "#6366f1"} erro={e.cor} className="[&_input]:h-10 [&_input]:p-1" />
        <Selecao name="categoria" label="Categoria" defaultValue={v?.categoria ?? ""} erro={e.categoria}>
          <option value="">Sem categoria</option>
          <option value="origem">Origem</option>
          <option value="interesse">Interesse</option>
          <option value="status">Status</option>
          <option value="financeiro">Financeiro</option>
        </Selecao>
        <BotaoEnviar>Criar tag</BotaoEnviar>
      </div>
    </form>
  );
}
