"use client";

import Link from "next/link";
import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, CampoTexto } from "@/components/forms/campos";
import { buttonVariants } from "@/components/ui/button";
import type { EstadoAcao } from "@/lib/acoes";

export function FormSala({
  acao,
  sala,
}: {
  acao: (estado: EstadoAcao, fd: FormData) => Promise<EstadoAcao>;
  sala?: { nome: string; descricao: string | null; ativa: boolean };
}) {
  const [estado, enviar] = useActionState(acao, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="max-w-xl space-y-5">
      <AlertaForm estado={estado} />
      <Campo name="nome" label="Nome da sala" defaultValue={v?.nome ?? sala?.nome} erro={e.nome} required />
      <CampoTexto name="descricao" label="Descrição" rows={2} defaultValue={v?.descricao ?? sala?.descricao ?? ""} erro={e.descricao} />
      <CampoCheck name="ativa" label="Sala ativa" defaultChecked={v ? v.ativa === "on" : (sala?.ativa ?? true)} />
      <div className="flex gap-2">
        <BotaoEnviar>Salvar</BotaoEnviar>
        <Link href="/salas" className={buttonVariants({ variant: "outline" })}>Cancelar</Link>
      </div>
    </form>
  );
}
