"use client";

import { useActionState, useState } from "react";
import { AlertaForm, BotaoEnviar, CampoTexto } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { salvarModelo } from "@/modules/lembretes/actions";
import { DESCRICAO_VARIAVEL, VARIAVEIS, renderizarModelo } from "@/modules/lembretes/utils";

const EXEMPLO = {
  nome_cliente: "Mariana",
  servico: "Limpeza",
  profissional: "Dra. Carla",
  data: "sexta-feira, 12/12",
  hora: "14:30",
  endereco: "Rua das Flores, 100 - Centro - São Paulo/SP",
  orientacoes_preparo: "Chegue 10 minutos antes.",
  link_pagamento: "",
};

export function FormModelo({ tipo, titulo, corpo }: { tipo: "lembrete" | "pesquisa"; titulo: string; corpo: string }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(salvarModelo.bind(null, tipo), {});
  const [texto, setTexto] = useState(estado.valores?.corpo ?? corpo);
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="space-y-3 rounded-lg border p-4">
      <h3 className="text-sm font-semibold">{titulo}</h3>
      <AlertaForm estado={estado} />
      <CampoTexto name="corpo" label="Mensagem" rows={7} value={texto} onChange={(ev) => setTexto(ev.target.value)} erro={e.corpo} maxLength={1000} />
      <div className="flex flex-wrap gap-1.5">
        {VARIAVEIS.map((v) => (
          <button key={v} type="button" title={DESCRICAO_VARIAVEL[v]} onClick={() => setTexto((t) => `${t}{${v}}`)} className="rounded-md border bg-muted px-2 py-0.5 font-mono text-xs hover:bg-muted/70">
            {`{${v}}`}
          </button>
        ))}
      </div>
      <div className="rounded-lg bg-muted/50 p-3 text-sm">
        <p className="mb-1 text-xs font-medium text-muted-foreground">Prévia com dados de exemplo</p>
        <p className="whitespace-pre-wrap">{renderizarModelo(texto, EXEMPLO)}</p>
      </div>
      <BotaoEnviar>Salvar modelo</BotaoEnviar>
    </form>
  );
}
