"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, CampoTexto, Selecao } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { criarAgendamento } from "@/modules/agenda/actions";

export function FormAgendamento({
  clienteId,
  clienteNome,
  servicoId,
  profissionalId,
  data,
  hora,
  salaId,
  salas,
  resumo,
}: {
  clienteId: string | null;
  clienteNome: string | null;
  servicoId: string;
  profissionalId: string;
  data: string;
  hora: string;
  salaId: string;
  salas: { id: string; nome: string }[];
  resumo: string;
}) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(criarAgendamento, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="max-w-2xl space-y-4 rounded-lg border p-4">
      <p className="text-sm font-medium">{resumo}</p>
      <AlertaForm estado={estado} />
      <input type="hidden" name="servico_id" value={servicoId} />
      <input type="hidden" name="profissional_id" value={profissionalId} />
      <input type="hidden" name="data" value={data} />
      <input type="hidden" name="hora" value={hora} />
      {clienteId ? (
        <>
          <input type="hidden" name="cliente_id" value={clienteId} />
          <p className="text-sm">Cliente: <strong>{clienteNome}</strong></p>
        </>
      ) : (
        <Campo name="telefone" label="Telefone do cliente (WhatsApp)" type="tel" inputMode="tel" placeholder="(11) 99999-0001" defaultValue={v?.telefone} erro={e.telefone} dica="O cliente precisa estar cadastrado." required />
      )}
      {(e.servico_id || e.profissional_id || e.data || e.hora) && (
        <p className="text-sm text-destructive">{e.servico_id ?? e.profissional_id ?? e.data ?? e.hora}</p>
      )}
      <Selecao name="sala_id" label="Sala (opcional)" defaultValue={v?.sala_id ?? salaId} erro={e.sala_id}>
        <option value="">Sem sala definida</option>
        {salas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}
      </Selecao>
      <CampoTexto name="observacoes" label="Observações" rows={2} defaultValue={v?.observacoes} erro={e.observacoes} />
      <CampoCheck name="encaixe" label="Encaixe" dica="Ignora expediente e antecedência mínima. Não ignora bloqueios nem horários já ocupados." defaultChecked={v?.encaixe === "on"} />
      <BotaoEnviar>Agendar</BotaoEnviar>
    </form>
  );
}
