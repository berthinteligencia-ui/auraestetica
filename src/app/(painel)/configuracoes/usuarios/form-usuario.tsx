"use client";

import Link from "next/link";
import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, Selecao } from "@/components/forms/campos";
import { buttonVariants } from "@/components/ui/button";
import type { EstadoAcao } from "@/lib/acoes";
import { DESCRICAO_PAPEL, PAPEIS, ROTULO_PAPEL } from "@/lib/auth/papeis";

export function FormUsuario({
  acao,
  usuario,
}: {
  acao: (estado: EstadoAcao, fd: FormData) => Promise<EstadoAcao>;
  usuario?: { nome: string; email: string; papel: string; ativo: boolean };
}) {
  const [estado, enviar] = useActionState(acao, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  const edicao = Boolean(usuario);
  return (
    <form action={enviar} className="max-w-xl space-y-5">
      <AlertaForm estado={estado} />
      <Campo name="nome" label="Nome" defaultValue={v?.nome ?? usuario?.nome} erro={e.nome} required />
      {edicao ? (
        <Campo name="email_leitura" label="E-mail" value={usuario!.email} readOnly disabled dica="O e-mail não pode ser alterado." />
      ) : (
        <Campo name="email" label="E-mail" type="email" defaultValue={v?.email} erro={e.email} dica="Enviaremos um convite para criar a senha." required />
      )}
      <Selecao name="papel" label="Perfil de acesso" defaultValue={v?.papel ?? usuario?.papel ?? "atendente"} erro={e.papel}>
        {PAPEIS.map((p) => (
          <option key={p} value={p}>{ROTULO_PAPEL[p]}</option>
        ))}
      </Selecao>
      <ul className="space-y-1 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
        {PAPEIS.map((p) => (
          <li key={p}><strong className="text-foreground">{ROTULO_PAPEL[p]}:</strong> {DESCRICAO_PAPEL[p]}</li>
        ))}
      </ul>
      {edicao && <CampoCheck name="ativo" label="Usuário ativo" dica="Desativar bloqueia o acesso imediatamente." defaultChecked={v ? v.ativo === "on" : usuario?.ativo} />}
      <div className="flex gap-2">
        <BotaoEnviar>{edicao ? "Salvar" : "Enviar convite"}</BotaoEnviar>
        <Link href="/configuracoes/usuarios" className={buttonVariants({ variant: "outline" })}>Cancelar</Link>
      </div>
    </form>
  );
}
