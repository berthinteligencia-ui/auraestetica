"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo } from "@/components/forms/campos";
import { definirSenha } from "@/modules/auth/actions";

export default function DefinirSenhaPage() {
  const [estado, acao] = useActionState(definirSenha, {});
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading text-[26px] font-semibold leading-tight tracking-tight text-foreground">
          Definir nova senha
        </h1>
        <p className="text-sm text-muted-foreground">
          Crie uma senha para acessar o painel (mínimo de 10 caracteres, com letras e números).
        </p>
      </div>
      <form action={acao} className="flex flex-col gap-4">
        <AlertaForm estado={estado} />
        <Campo name="senha" label="Nova senha" type="password" autoComplete="new-password" erro={estado.erros?.senha} required />
        <Campo name="confirmacao" label="Confirmar senha" type="password" autoComplete="new-password" erro={estado.erros?.confirmacao} required />
        <BotaoEnviar className="h-11 w-full">Salvar senha</BotaoEnviar>
      </form>
    </div>
  );
}
