"use client";

import { useActionState, useEffect, useRef } from "react";
import { AlertaForm, BotaoEnviar, CampoTexto, Campo, Selecao } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { CANAIS_CONSENTIMENTO, ROTULO_CONSENTIMENTO, TIPOS_CONSENTIMENTO } from "@/modules/clientes/schema";

type Acao = (estado: EstadoAcao, fd: FormData) => Promise<EstadoAcao>;

const ROTULO_CANAL: Record<(typeof CANAIS_CONSENTIMENTO)[number], string> = {
  painel: "Painel (digitado pela equipe)",
  presencial: "Presencial / termo assinado",
  formulario: "Formulário",
  whatsapp: "WhatsApp",
};

export function FormConsentimento({ acao }: { acao: Acao }) {
  const [estado, enviar] = useActionState(acao, {});
  return (
    <form action={enviar} className="grid gap-3 sm:grid-cols-4 sm:items-end">
      <Selecao name="tipo" label="Consentimento">
        {TIPOS_CONSENTIMENTO.map((t) => (
          <option key={t} value={t}>{ROTULO_CONSENTIMENTO[t]}</option>
        ))}
      </Selecao>
      <Selecao name="concedido" label="Ação" defaultValue="sim">
        <option value="sim">Concedido</option>
        <option value="nao">Revogado (opt-out)</option>
      </Selecao>
      <Selecao name="canal" label="Canal" defaultValue="painel">
        {CANAIS_CONSENTIMENTO.map((c) => (
          <option key={c} value={c}>{ROTULO_CANAL[c]}</option>
        ))}
      </Selecao>
      <BotaoEnviar>Registrar</BotaoEnviar>
      <div className="sm:col-span-4"><AlertaForm estado={estado} /></div>
    </form>
  );
}

export function FormNota({ acao }: { acao: Acao }) {
  const [estado, enviar] = useActionState(acao, {});
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (estado.ok) ref.current?.reset();
  }, [estado]);
  return (
    <form ref={ref} action={enviar} className="space-y-3">
      <CampoTexto name="texto" label="Nova nota interna" rows={3} erro={estado.erros?.texto} dica="Armazenada cifrada. Visível para admin, atendente e profissional." />
      <AlertaForm estado={estado} />
      <BotaoEnviar variante="secondary">Adicionar nota</BotaoEnviar>
    </form>
  );
}

export function FormAnonimizar({ acao }: { acao: Acao }) {
  const [estado, enviar] = useActionState(acao, {});
  return (
    <form action={enviar} className="space-y-3">
      <AlertaForm estado={estado} />
      <Campo name="confirmacao" label='Para confirmar, digite ANONIMIZAR' autoComplete="off" />
      <BotaoEnviar variante="destructive">Anonimizar cliente</BotaoEnviar>
    </form>
  );
}
