"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { pedirAnalise } from "@/modules/marketing/actions";

export function BotaoAnalisar() {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(pedirAnalise, {});
  return (
    <form action={enviar} className="flex flex-wrap items-center gap-2">
      <AlertaForm estado={estado} />
      <BotaoEnviar>Analisar agora</BotaoEnviar>
    </form>
  );
}
