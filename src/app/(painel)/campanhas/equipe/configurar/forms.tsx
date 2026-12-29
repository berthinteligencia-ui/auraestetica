"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, CampoTexto } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { salvarChaveGemini, salvarConfigMarketing } from "@/modules/marketing/actions";
import type { ConfigMarketing } from "@/modules/marketing/tipos";

export function FormConfig({ c, exemplo }: { c: ConfigMarketing | null; exemplo: string }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(salvarConfigMarketing, {});
  const e = estado.erros ?? {};
  const v = estado.valores;
  const marcado = (k: "automatico" | "gerar_midia", padrao: boolean) => (v ? v[k] === "on" : (c?.[k] ?? padrao));
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      <CampoTexto name="publico" label="Quem você quer alcançar" rows={3} maxLength={1000} placeholder="Ex.: adultos de 25 a 50 anos do bairro, muitos com medo de dentista" defaultValue={v?.publico ?? c?.publico ?? ""} erro={e.publico} required />
      <CampoTexto name="objetivos" label="O que você espera do Instagram" rows={2} maxLength={1000} placeholder="Ex.: mais avaliações agendadas e ficar conhecido na região" defaultValue={v?.objetivos ?? c?.objetivos ?? ""} erro={e.objetivos} />
      <CampoTexto name="tom" label="Jeito de falar" rows={2} maxLength={500} placeholder="Ex.: acolhedor, simples, sem termos difíceis" defaultValue={v?.tom ?? c?.tom ?? ""} erro={e.tom} />
      <CampoTexto name="evitar" label="O que nunca falar" rows={2} maxLength={1000} defaultValue={v?.evitar ?? c?.evitar ?? ""} erro={e.evitar} />
      <Campo name="assinatura" label="Identificação que vai no fim de toda legenda" maxLength={200} placeholder={exemplo} defaultValue={v?.assinatura ?? c?.assinatura ?? ""} erro={e.assinatura} dica="Nome do responsável, conselho e número (e RQE, se for médico especialista). Os conselhos exigem essa identificação na publicidade." required />
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo name="posts_semana" label="Posts por semana" type="number" min={1} max={7} defaultValue={v?.posts_semana ?? c?.posts_semana ?? 3} erro={e.posts_semana} required />
        <Campo name="limite_mensal_usd" label="Limite por mês para imagens e vídeos (US$)" type="number" min={0} max={1000} step="0.5" defaultValue={v?.limite_mensal_usd ?? c?.limite_mensal_usd ?? 10} erro={e.limite_mensal_usd} dica="Cerca de US$ 0,06 por imagem e US$ 0,60 por vídeo de 8 segundos." required />
      </div>
      <CampoCheck name="gerar_midia" label="Criar imagens e vídeos com IA" dica="Desligado: a equipe escreve e você envia as fotos e os vídeos." defaultChecked={marcado("gerar_midia", true)} />
      <CampoCheck name="automatico" label="Planejar toda semana sozinha" dica="A equipe prepara os posts a cada 7 dias. Publicar continua dependendo da sua aprovação." defaultChecked={marcado("automatico", false)} />
      <BotaoEnviar>Salvar</BotaoEnviar>
    </form>
  );
}

export function FormGemini() {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(salvarChaveGemini, {});
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      <Campo name="chave" label="Chave do Gemini" type="password" autoComplete="off" spellCheck={false} maxLength={300} erro={estado.erros?.chave} dica="Não muda a IA que atende no WhatsApp." required />
      <BotaoEnviar variante="secondary">Testar e salvar</BotaoEnviar>
    </form>
  );
}
