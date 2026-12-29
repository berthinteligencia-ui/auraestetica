"use client";

import Link from "next/link";
import { useActionState } from "react";
import { ArrowLeft } from "lucide-react";
import { AlertaForm, BotaoEnviar, Campo } from "@/components/forms/campos";
import { solicitarRecuperacao } from "@/modules/auth/actions";

export default function RecuperarSenhaPage() {
  const [estado, acao] = useActionState(solicitarRecuperacao, {});
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading text-[26px] font-semibold leading-tight tracking-tight text-foreground">
          Recuperar senha
        </h1>
        <p className="text-sm text-muted-foreground">
          Informe seu e-mail profissional para receber o link de redefinição de senha.
        </p>
      </div>
      <form action={acao} className="flex flex-col gap-4">
        <AlertaForm estado={estado} />
        <Campo name="email" label="E-mail profissional" type="email" autoComplete="username" erro={estado.erros?.email} required />
        <BotaoEnviar className="h-11 w-full">Enviar link</BotaoEnviar>
        <p className="text-center text-sm">
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 font-medium text-primary underline-offset-4 hover:underline"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            Voltar ao login
          </Link>
        </p>
      </form>
    </div>
  );
}
