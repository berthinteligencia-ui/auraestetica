"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, CampoTexto } from "@/components/forms/campos";
import { salvarAgente } from "@/modules/agente/actions";

export type ConfigAgenteForm = { ativo: boolean; nome: string; instrucoes: string; pode_agendar: boolean; limite_diario: number };

const EXEMPLO = `Horário de atendimento: segunda a sexta, das 8h às 18h; sábado até 12h.
Convênios: atendemos só particular e emitimos recibo para reembolso.
Pagamento: Pix, dinheiro e cartão em até 3x.
Estacionamento: gratuito na frente da clínica.
Tolerância de atraso: 15 minutos.`;

export function FormAgente({ config }: { config: ConfigAgenteForm }) {
  const [estado, enviar] = useActionState(salvarAgente, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="max-w-2xl space-y-5">
      <AlertaForm estado={estado} />
      <CampoCheck name="ativo" label="Responder clientes automaticamente" dica="Ele volta a atender quando o cliente escreve, mesmo que a equipe tenha respondido antes." defaultChecked={v ? v.ativo === "on" : config.ativo} />
      <CampoCheck name="pode_agendar" label="Confirmar presença e cancelar consultas" dica="Marcar e remarcar são sempre com a equipe: o assistente anota o dia e a hora, passa ao cliente a resposta dela e só marca quando ele aceita." defaultChecked={v ? v.pode_agendar === "on" : config.pode_agendar} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="nome" label="Nome do assistente" maxLength={40} defaultValue={v?.nome ?? config.nome} erro={e.nome} required />
        <Campo name="limite_diario" label="Máximo de respostas por conversa em 24 h" type="number" min={1} max={200} defaultValue={v?.limite_diario ?? config.limite_diario} erro={e.limite_diario} dica="Ao atingir, a conversa passa para a equipe." required />
      </div>
      <CampoTexto name="instrucoes" label="O que o assistente precisa saber" rows={12} maxLength={6000} placeholder={EXEMPLO} defaultValue={v?.instrucoes ?? config.instrucoes} erro={e.instrucoes} dica="Horários, convênios, formas de pagamento, regras da casa. Serviços, preços, profissionais e endereço já vêm do cadastro." />
      <BotaoEnviar>Salvar</BotaoEnviar>
    </form>
  );
}
