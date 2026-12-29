"use client";

import { useActionState, useState } from "react";
import { AlertaForm, BotaoEnviar, Campo, Selecao } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { criarBloqueio } from "@/modules/agenda/actions";
import { ROTULO_TIPO_BLOQUEIO, TIPOS_BLOQUEIO } from "@/modules/agenda/schema";

export function FormBloqueio({ profissionais, salas, hoje }: { profissionais: { id: string; nome: string }[]; salas: { id: string; nome: string }[]; hoje: string }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(criarBloqueio, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  const [diaInteiro, setDiaInteiro] = useState(v?.dia_inteiro === "on");
  return (
    <form action={enviar} className="max-w-2xl space-y-4 rounded-lg border p-4">
      <AlertaForm estado={estado} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Selecao name="tipo" label="Tipo" defaultValue={v?.tipo ?? "bloqueio"} erro={e.tipo}>
          {TIPOS_BLOQUEIO.map((t) => <option key={t} value={t}>{ROTULO_TIPO_BLOQUEIO[t]}</option>)}
        </Selecao>
        <Selecao name="profissional_id" label="Profissional" defaultValue={v?.profissional_id ?? ""} erro={e.profissional_id}>
          <option value="">Toda a clínica</option>
          {profissionais.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
        </Selecao>
        <Selecao name="sala_id" label="Sala" defaultValue={v?.sala_id ?? ""} erro={e.sala_id}>
          <option value="">Todas / não se aplica</option>
          {salas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}
        </Selecao>
      </div>
      <p className="text-xs text-muted-foreground">Sem profissional nem sala, o bloqueio vale para a clínica inteira (ex.: feriado).</p>
      <label className="flex items-center gap-2.5 text-sm">
        <input type="checkbox" name="dia_inteiro" checked={diaInteiro} onChange={(ev) => setDiaInteiro(ev.target.checked)} className="size-4 rounded border-input" />
        Dia(s) inteiro(s)
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="data_inicio" label="Data inicial" type="date" defaultValue={v?.data_inicio ?? hoje} erro={e.data_inicio} required />
        <Campo name="data_fim" label="Data final" type="date" defaultValue={v?.data_fim ?? v?.data_inicio ?? hoje} erro={e.data_fim} required />
        {!diaInteiro && (
          <>
            <Campo name="hora_inicio" label="Hora inicial" type="time" defaultValue={v?.hora_inicio ?? "08:00"} erro={e.hora_inicio} />
            <Campo name="hora_fim" label="Hora final" type="time" defaultValue={v?.hora_fim ?? "12:00"} erro={e.hora_fim} />
          </>
        )}
      </div>
      <Campo name="motivo" label="Motivo" maxLength={200} defaultValue={v?.motivo} erro={e.motivo} placeholder="Ex.: consulta médica, feriado municipal" />
      <BotaoEnviar>Criar bloqueio</BotaoEnviar>
    </form>
  );
}
