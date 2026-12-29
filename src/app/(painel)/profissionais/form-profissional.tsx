"use client";

import Link from "next/link";
import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, Selecao } from "@/components/forms/campos";
import { buttonVariants } from "@/components/ui/button";
import type { EstadoAcao } from "@/lib/acoes";

export type ProfissionalForm = {
  nome: string;
  especialidade: string | null;
  registro_conselho: string | null;
  cor: string;
  comissao_percentual: number;
  usuario_id: string | null;
  ativo: boolean;
};

export function FormProfissional({
  acao,
  profissional,
  usuarios,
}: {
  acao: (estado: EstadoAcao, fd: FormData) => Promise<EstadoAcao>;
  profissional?: ProfissionalForm;
  usuarios: { id: string; nome: string; email: string }[];
}) {
  const [estado, enviar] = useActionState(acao, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="max-w-2xl space-y-5">
      <AlertaForm estado={estado} />
      <Campo name="nome" label="Nome" defaultValue={v?.nome ?? profissional?.nome} erro={e.nome} required />
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="especialidade" label="Especialidade" defaultValue={v?.especialidade ?? profissional?.especialidade ?? ""} erro={e.especialidade} />
        <Campo name="registro_conselho" label="Registro no conselho" placeholder="CRO 12345" defaultValue={v?.registro_conselho ?? profissional?.registro_conselho ?? ""} erro={e.registro_conselho} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="comissao_percentual" label="Comissão (%)" inputMode="decimal" defaultValue={v?.comissao_percentual ?? profissional?.comissao_percentual ?? 0} erro={e.comissao_percentual} />
        <Campo name="cor" label="Cor na agenda" type="color" defaultValue={v?.cor ?? profissional?.cor ?? "#3b82f6"} erro={e.cor} className="[&_input]:h-9 [&_input]:p-1" />
      </div>
      <Selecao name="usuario_id" label="Usuário de acesso (opcional)" defaultValue={v?.usuario_id ?? profissional?.usuario_id ?? ""} erro={e.usuario_id}>
        <option value="">Sem login no sistema</option>
        {usuarios.map((u) => (
          <option key={u.id} value={u.id}>{u.nome} ({u.email})</option>
        ))}
      </Selecao>
      <CampoCheck name="ativo" label="Profissional ativo" defaultChecked={v ? v.ativo === "on" : (profissional?.ativo ?? true)} />
      <div className="flex gap-2">
        <BotaoEnviar>Salvar</BotaoEnviar>
        <Link href="/profissionais" className={buttonVariants({ variant: "outline" })}>Cancelar</Link>
      </div>
    </form>
  );
}
