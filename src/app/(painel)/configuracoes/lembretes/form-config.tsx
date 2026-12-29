"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { salvarConfigLembretes } from "@/modules/lembretes/actions";

export type ConfigLembretes = { ativo: boolean; silencioso_inicio: string; silencioso_fim: string; pesquisa_dias: number | null };

export function FormConfig({ config }: { config: ConfigLembretes }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(salvarConfigLembretes, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="space-y-4 rounded-lg border p-4">
      <h2 className="text-base font-semibold">Envio</h2>
      <AlertaForm estado={estado} />
      <label className="flex items-start gap-2.5 text-sm">
        <input type="checkbox" name="ativo" defaultChecked={v ? v.ativo === "on" : config.ativo} className="mt-0.5 size-4 rounded border-input" />
        <span>
          Enviar lembretes automáticos
          <span className="block text-xs text-muted-foreground">Precisa do WhatsApp conectado (Configurações → WhatsApp). O envio acontece enquanto o sistema estiver ligado.</span>
        </span>
      </label>
      <div className="grid gap-4 sm:grid-cols-3">
        <Campo name="silencioso_inicio" label="Silêncio a partir de" type="time" defaultValue={v?.silencioso_inicio ?? config.silencioso_inicio} erro={e.silencioso_inicio} required />
        <Campo name="silencioso_fim" label="Silêncio até" type="time" defaultValue={v?.silencioso_fim ?? config.silencioso_fim} erro={e.silencioso_fim} required />
        <Campo name="pesquisa_dias" label="Pesquisa de satisfação após (dias)" type="number" inputMode="numeric" min={0} max={90} placeholder="Desligada" defaultValue={v?.pesquisa_dias ?? (config.pesquisa_dias ?? "")} erro={e.pesquisa_dias} dica="Deixe em branco para não enviar." />
      </div>
      <p className="text-xs text-muted-foreground">
        Fora da janela de silêncio o lembrete é antecipado para o último horário permitido. Se esse horário já passou, o lembrete daquela antecedência não é enviado.
      </p>
      <BotaoEnviar>Salvar</BotaoEnviar>
    </form>
  );
}
