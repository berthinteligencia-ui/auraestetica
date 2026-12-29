"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, Selecao } from "@/components/forms/campos";
import { salvarClinica } from "@/modules/clinica/actions";
import { FUSOS } from "@/modules/clinica/fusos";

export type ClinicaForm = {
  nome: string;
  razao_social: string | null;
  cnpj: string | null;
  telefone: string | null;
  email: string | null;
  ramo: string | null;
  fuso_horario: string;
  endereco: Record<string, string>;
};

export function FormClinica({ clinica }: { clinica: ClinicaForm }) {
  const [estado, enviar] = useActionState(salvarClinica, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  const end = clinica.endereco ?? {};
  return (
    <form action={enviar} className="max-w-2xl space-y-5">
      <AlertaForm estado={estado} />
      <Campo name="nome" label="Nome da clínica" defaultValue={v?.nome ?? clinica.nome} erro={e.nome} required />
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="razao_social" label="Razão social" defaultValue={v?.razao_social ?? clinica.razao_social ?? ""} erro={e.razao_social} />
        <Campo name="cnpj" label="CNPJ" inputMode="numeric" defaultValue={v?.cnpj ?? clinica.cnpj ?? ""} erro={e.cnpj} />
        <Campo name="telefone" label="Telefone" defaultValue={v?.telefone ?? clinica.telefone ?? ""} erro={e.telefone} />
        <Campo name="email" label="E-mail" type="email" defaultValue={v?.email ?? clinica.email ?? ""} erro={e.email} />
        <Campo name="ramo" label="Ramo / especialidade" defaultValue={v?.ramo ?? clinica.ramo ?? ""} erro={e.ramo} placeholder="Odontologia, estética..." />
        <Selecao name="fuso_horario" label="Fuso horário" defaultValue={v?.fuso_horario ?? clinica.fuso_horario} erro={e.fuso_horario}>
          {FUSOS.map((f) => (
            <option key={f.valor} value={f.valor}>{f.rotulo}</option>
          ))}
        </Selecao>
      </div>
      <fieldset className="space-y-4 rounded-lg border p-4">
        <legend className="px-1 text-sm font-medium">Endereço</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          <Campo name="cep" label="CEP" defaultValue={v?.cep ?? end.cep ?? ""} />
          <Campo name="logradouro" label="Logradouro" className="sm:col-span-2" defaultValue={v?.logradouro ?? end.logradouro ?? ""} />
          <Campo name="numero" label="Número" defaultValue={v?.numero ?? end.numero ?? ""} />
          <Campo name="complemento" label="Complemento" className="sm:col-span-2" defaultValue={v?.complemento ?? end.complemento ?? ""} />
          <Campo name="bairro" label="Bairro" defaultValue={v?.bairro ?? end.bairro ?? ""} />
          <Campo name="cidade" label="Cidade" defaultValue={v?.cidade ?? end.cidade ?? ""} />
          <Campo name="uf" label="UF" maxLength={2} defaultValue={v?.uf ?? end.uf ?? ""} />
        </div>
      </fieldset>
      <BotaoEnviar>Salvar</BotaoEnviar>
    </form>
  );
}
