"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, Selecao } from "@/components/forms/campos";
import { Button } from "@/components/ui/button";
import type { EstadoAcao } from "@/lib/acoes";
import { PROXIMOS_STATUS, ROTULO_ACAO_STATUS, type StatusAgendamento } from "@/modules/agenda/schema";

type Acao = (estado: EstadoAcao, fd: FormData) => Promise<EstadoAcao>;

export function AcoesStatus({ acao, status, permitidos }: { acao: Acao; status: StatusAgendamento; permitidos: readonly StatusAgendamento[] }) {
  const [estado, enviar] = useActionState(acao, {});
  const opcoes = PROXIMOS_STATUS[status].filter((s) => permitidos.includes(s));
  if (opcoes.length === 0) return <p className="text-sm text-muted-foreground">Nenhuma ação disponível para este status.</p>;
  const cancelavel = opcoes.includes("cancelado");
  return (
    <form action={enviar} className="space-y-3">
      <AlertaForm estado={estado} />
      {cancelavel && <Campo name="motivo" label="Motivo (para cancelamento)" maxLength={300} placeholder="Opcional" />}
      <div className="flex flex-wrap gap-2">
        {opcoes.map((s) => (
          <Button key={s} type="submit" name="status" value={s} variant={s === "cancelado" || s === "faltou" ? "destructive" : s === "confirmado" || s === "concluido" ? "default" : "secondary"}>
            {ROTULO_ACAO_STATUS[s]}
          </Button>
        ))}
      </div>
    </form>
  );
}

export function FormRemarcar({
  acao,
  data,
  hora,
  profissionalId,
  salaId,
  profissionais,
  salas,
  restantes,
}: {
  acao: Acao;
  data: string;
  hora: string;
  profissionalId: string;
  salaId: string;
  profissionais: { id: string; nome: string }[];
  salas: { id: string; nome: string }[];
  restantes: number;
}) {
  const [estado, enviar] = useActionState(acao, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {restantes > 0 ? `${restantes} remarcação(ões) restante(s) pela regra da clínica.` : "O limite de remarcações foi atingido: só é possível remarcar como encaixe."}
      </p>
      <AlertaForm estado={estado} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo name="data" label="Nova data" type="date" defaultValue={v?.data ?? data} erro={e.data} required />
        <Campo name="hora" label="Nova hora" type="time" defaultValue={v?.hora ?? hora} erro={e.hora} required />
        <Selecao name="profissional_id" label="Profissional" defaultValue={v?.profissional_id ?? profissionalId} erro={e.profissional_id}>
          {profissionais.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
        </Selecao>
        <Selecao name="sala_id" label="Sala" defaultValue={v?.sala_id ?? salaId} erro={e.sala_id}>
          <option value="">Manter a atual</option>
          {salas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}
        </Selecao>
      </div>
      <CampoCheck name="encaixe" label="Encaixe (ignora expediente, antecedência e limite de remarcações)" defaultChecked={v?.encaixe === "on"} />
      <BotaoEnviar variante="secondary">Remarcar</BotaoEnviar>
    </form>
  );
}
