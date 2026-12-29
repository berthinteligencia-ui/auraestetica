"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { conectarInstagram } from "@/modules/marketing/actions";

export function FormInstagram() {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(conectarInstagram, {});
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      <Campo name="token" label="Código de acesso (token)" type="password" autoComplete="off" spellCheck={false} maxLength={1000} erro={estado.erros?.token} dica="Fica guardado com criptografia e não aparece mais na tela." required />
      <BotaoEnviar>Testar e conectar</BotaoEnviar>
    </form>
  );
}
