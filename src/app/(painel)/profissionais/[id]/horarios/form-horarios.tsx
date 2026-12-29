"use client";

import { useActionState, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { AlertaForm, BotaoEnviar } from "@/components/forms/campos";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { EstadoAcao } from "@/lib/acoes";
import { salvarHorarios } from "@/modules/agenda/actions";
import { NOMES_DIAS_LONGOS } from "@/modules/agenda/tempo";

const CAMPOS = ["1_ini", "1_fim", "2_ini", "2_fim"];

/** Preenche os dias marcados com o horário de um dia. Só muda a tela: quem grava é o botão Salvar. */
function RepetirHorario({ dias, formulario }: { dias: number[]; formulario: React.RefObject<HTMLFormElement | null> }) {
  const [origem, setOrigem] = useState(1);
  const [destinos, setDestinos] = useState([2, 3, 4, 5]); // dias úteis
  const [aviso, setAviso] = useState("");

  function copiar() {
    const campo = (dia: number, nome: string) => formulario.current?.elements.namedItem(`d${dia}_${nome}`) as HTMLInputElement;
    const valores = CAMPOS.map((nome) => campo(origem, nome).value);
    const alvos = destinos.filter((d) => d !== origem);
    if (valores.every((v) => !v)) return setAviso(`Preencha primeiro o horário de ${NOMES_DIAS_LONGOS[origem]}.`);
    if (!alvos.length) return setAviso("Marque pelo menos um dia para receber o horário.");
    for (const dia of alvos) CAMPOS.forEach((nome, i) => (campo(dia, nome).value = valores[i]));
    setAviso("Horário copiado. Confira e clique em Salvar expediente.");
  }

  return (
    <fieldset className="space-y-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">Repetir horário</legend>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Copiar o horário de
        <select value={origem} onChange={(e) => { setOrigem(Number(e.target.value)); setAviso(""); }} className="h-9 rounded-xl border border-input bg-surface-low px-3 text-sm">
          {dias.map((d) => (
            <option key={d} value={d}>{NOMES_DIAS_LONGOS[d]}</option>
          ))}
        </select>
        para:
      </label>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {dias.filter((d) => d !== origem).map((d) => (
          <label key={d} className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" className="size-4" checked={destinos.includes(d)} onChange={(e) => { setDestinos((a) => (e.target.checked ? [...a, d] : a.filter((x) => x !== d))); setAviso(""); }} />
            {NOMES_DIAS_LONGOS[d]}
          </label>
        ))}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={copiar}>
        <Copy /> Copiar horário
      </Button>
      <p role="status" className="text-sm text-muted-foreground">{aviso}</p>
    </fieldset>
  );
}

/** Valores iniciais: { "d1_1_ini": "08:00", ... } */
export function FormHorarios({ profissionalId, iniciais }: { profissionalId: string; iniciais: Record<string, string> }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(salvarHorarios.bind(null, profissionalId), {});
  const v = { ...iniciais, ...(estado.valores ?? {}) };
  const e = estado.erros ?? {};
  const dias = [1, 2, 3, 4, 5, 6, 0]; // semana começando na segunda
  const formulario = useRef<HTMLFormElement>(null);
  return (
    <form ref={formulario} action={enviar} className="max-w-3xl space-y-4">
      <AlertaForm estado={estado} />
      <p className="text-sm text-muted-foreground">Até dois blocos por dia (ex.: manhã e tarde, com pausa para o almoço). Deixe em branco os dias sem atendimento.</p>
      <RepetirHorario dias={dias} formulario={formulario} />
      <div className="divide-y rounded-lg border">
        {dias.map((dia) => (
          <div key={dia} className="grid items-start gap-2 p-3 sm:grid-cols-[7rem_1fr_1fr]">
            <span className="pt-2 text-sm font-medium">{NOMES_DIAS_LONGOS[dia]}</span>
            {[1, 2].map((b) => {
              const chave = `d${dia}_${b}`;
              return (
                <div key={b}>
                  <div className="flex items-center gap-2">
                    <Input type="time" name={`${chave}_ini`} aria-label={`${NOMES_DIAS_LONGOS[dia]}, bloco ${b}, início`} defaultValue={v[`${chave}_ini`] ?? ""} aria-invalid={Boolean(e[chave])} />
                    <span className="text-muted-foreground">às</span>
                    <Input type="time" name={`${chave}_fim`} aria-label={`${NOMES_DIAS_LONGOS[dia]}, bloco ${b}, fim`} defaultValue={v[`${chave}_fim`] ?? ""} aria-invalid={Boolean(e[chave])} />
                  </div>
                  {e[chave] && <p className="mt-1 text-xs text-destructive">{e[chave]}</p>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <BotaoEnviar>Salvar expediente</BotaoEnviar>
    </form>
  );
}
