"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { salvarConfigAgenda } from "@/modules/agenda/actions";

export type ConfigAgenda = {
  antecedencia_min_horas: number;
  limite_remarcacoes: number;
  slot_min: number;
  janela_max_dias: number;
  horas_expirar_sinal: number;
};

export function FormConfigAgenda({ config }: { config: ConfigAgenda }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(salvarConfigAgenda, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  const num = (k: keyof ConfigAgenda) => v?.[k] ?? String(config[k]);
  return (
    <form action={enviar} className="max-w-2xl space-y-4">
      <AlertaForm estado={estado} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="slot_min" label="Intervalo entre horários (min)" type="number" inputMode="numeric" min={5} max={120} defaultValue={num("slot_min")} erro={e.slot_min} dica="Granularidade dos horários oferecidos." required />
        <Campo name="antecedencia_min_horas" label="Antecedência mínima (horas)" type="number" inputMode="numeric" min={0} max={720} defaultValue={num("antecedencia_min_horas")} erro={e.antecedencia_min_horas} dica="Não agenda para daqui a menos que isso (encaixes ignoram)." required />
        <Campo name="janela_max_dias" label="Agendar com até (dias)" type="number" inputMode="numeric" min={1} max={365} defaultValue={num("janela_max_dias")} erro={e.janela_max_dias} required />
        <Campo name="limite_remarcacoes" label="Limite de remarcações" type="number" inputMode="numeric" min={0} max={20} defaultValue={num("limite_remarcacoes")} erro={e.limite_remarcacoes} dica="Por agendamento." required />
        <Campo name="horas_expirar_sinal" label="Prazo do sinal (horas)" type="number" inputMode="numeric" min={1} max={168} defaultValue={num("horas_expirar_sinal")} erro={e.horas_expirar_sinal} dica="Pré-agendamento sem pagamento libera o horário depois disso." required />
      </div>
      <BotaoEnviar>Salvar</BotaoEnviar>
    </form>
  );
}
