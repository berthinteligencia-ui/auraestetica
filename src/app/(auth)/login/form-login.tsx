"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { ArrowRight, Eye, EyeOff, Lock, Mail } from "lucide-react";
import { AlertaForm, BotaoEnviar } from "@/components/forms/campos";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { entrar } from "@/modules/auth/actions";

export function FormLogin({ avisoLink }: { avisoLink: boolean }) {
  const [estado, acao] = useActionState(entrar, {});
  const [mostrarSenha, setMostrarSenha] = useState(false);

  return (
    <form action={acao} className="flex flex-col gap-4">
      {avisoLink && (
        <p role="alert" className="rounded-xl border border-warning/30 bg-warning-container px-3.5 py-2.5 text-sm text-on-warning-container">
          O link expirou ou já foi usado. Solicite um novo ao administrador ou use &quot;Esqueci minha senha&quot;.
        </p>
      )}
      <AlertaForm estado={estado} />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="email">E-mail profissional</Label>
        <div className="relative">
          <Mail className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            placeholder="nome@suaclinica.com.br"
            defaultValue={estado.valores?.email}
            aria-invalid={Boolean(estado.erros?.email)}
            className="h-11 pl-10"
            required
          />
        </div>
        {estado.erros?.email && <p className="text-xs text-destructive">{estado.erros.email}</p>}
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="senha">Senha</Label>
          <Link href="/recuperar-senha" className="text-xs font-medium text-primary underline-offset-4 hover:underline">
            Esqueci minha senha
          </Link>
        </div>
        <div className="relative">
          <Lock className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            id="senha"
            name="senha"
            type={mostrarSenha ? "text" : "password"}
            autoComplete="current-password"
            placeholder="Digite sua senha"
            aria-invalid={Boolean(estado.erros?.senha)}
            className="h-11 pl-10 pr-10"
            required
          />
          <button
            type="button"
            onClick={() => setMostrarSenha((v) => !v)}
            aria-label={mostrarSenha ? "Ocultar senha" : "Mostrar senha"}
            className="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-container hover:text-foreground"
          >
            {mostrarSenha ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
          </button>
        </div>
        {estado.erros?.senha && <p className="text-xs text-destructive">{estado.erros.senha}</p>}
      </div>

      <BotaoEnviar className="mt-2 h-11 w-full text-sm">
        Entrar no painel
        <ArrowRight className="size-4" aria-hidden="true" />
      </BotaoEnviar>
    </form>
  );
}
