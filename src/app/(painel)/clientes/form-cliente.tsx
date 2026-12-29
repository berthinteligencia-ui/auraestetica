"use client";

import Link from "next/link";
import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, Selecao } from "@/components/forms/campos";
import { buttonVariants } from "@/components/ui/button";
import type { EstadoAcao } from "@/lib/acoes";
import { ROTULO_STATUS, STATUS_CLIENTE } from "@/modules/clientes/schema";

export type ClienteForm = {
  nome: string;
  telefone: string;
  email: string;
  cpf: string;
  data_nascimento: string;
  origem: string;
  status: string;
};

export function FormCliente({
  acao,
  cliente,
  tags,
  tagsSelecionadas,
  novo,
}: {
  acao: (estado: EstadoAcao, fd: FormData) => Promise<EstadoAcao>;
  cliente?: ClienteForm;
  tags: { id: string; nome: string }[];
  tagsSelecionadas: string[];
  novo?: boolean;
}) {
  const [estado, enviar] = useActionState(acao, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  const marcadas = new Set<string>(v ? (v._tags ?? "").split(",") : tagsSelecionadas);
  return (
    <form action={enviar} className="max-w-2xl space-y-5">
      <AlertaForm estado={estado} />
      <Campo name="nome" label="Nome completo" defaultValue={v?.nome ?? cliente?.nome} erro={e.nome} required />
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="telefone" label="Telefone (WhatsApp)" type="tel" inputMode="tel" placeholder="(11) 99999-0001" defaultValue={v?.telefone ?? cliente?.telefone} erro={e.telefone} required />
        <Campo name="email" label="E-mail" type="email" defaultValue={v?.email ?? cliente?.email} erro={e.email} />
        <Campo name="cpf" label="CPF" inputMode="numeric" placeholder="000.000.000-00" defaultValue={v?.cpf ?? cliente?.cpf} erro={e.cpf} dica="Guardado cifrado." />
        <Campo name="data_nascimento" label="Data de nascimento" type="date" defaultValue={v?.data_nascimento ?? cliente?.data_nascimento} erro={e.data_nascimento} />
        <Campo name="origem" label="Origem" placeholder="WhatsApp, indicação, Instagram..." defaultValue={v?.origem ?? cliente?.origem} erro={e.origem} />
        <Selecao name="status" label="Status" defaultValue={v?.status ?? cliente?.status ?? "lead"} erro={e.status}>
          {STATUS_CLIENTE.map((s) => (
            <option key={s} value={s}>{ROTULO_STATUS[s]}</option>
          ))}
        </Selecao>
      </div>

      {tags.length > 0 && (
        <fieldset className="space-y-2 rounded-lg border p-4">
          <legend className="px-1 text-sm font-medium">Tags</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {tags.map((t) => (
              <label key={t.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="tags" value={t.id} defaultChecked={marcadas.has(t.id)} className="size-4 rounded border-input" />
                {t.nome}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {novo && (
        <CampoCheck
          name="consentimento_tratamento"
          label="O cliente foi informado e consentiu com o tratamento dos seus dados (LGPD)"
          dica="Fica registrado com data, hora e o seu usuário."
        />
      )}

      <div className="flex gap-2">
        <BotaoEnviar>Salvar</BotaoEnviar>
        <Link href="/clientes" className={buttonVariants({ variant: "outline" })}>Cancelar</Link>
      </div>
    </form>
  );
}
