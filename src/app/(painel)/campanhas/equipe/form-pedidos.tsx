"use client";

import { useActionState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, CampoTexto, Selecao } from "@/components/forms/campos";
import type { EstadoAcao } from "@/lib/acoes";
import { criarPost, pedirPlano } from "@/modules/marketing/actions";
import { FORMATOS, ROTULO_FORMATO } from "@/modules/marketing/tipos";

export function FormPlano({ quantidade }: { quantidade: number }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(pedirPlano, {});
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      <Campo name="tema" label="Assunto (opcional)" maxLength={500} placeholder="Ex.: volta às aulas, saúde da gengiva" defaultValue={estado.valores?.tema ?? ""} dica="Vazio: o estrategista escolhe pelos seus serviços e resultados." />
      <Selecao name="quantidade" label="Quantos posts" defaultValue={estado.valores?.quantidade ?? String(quantidade)}>
        {[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n}</option>)}
      </Selecao>
      <BotaoEnviar>Pedir para a equipe</BotaoEnviar>
    </form>
  );
}

export function FormPost() {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(criarPost, {});
  const e = estado.erros ?? {};
  const v = estado.valores ?? {};
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      <Campo name="tema" id="tema-post" label="Sobre o que é o post" maxLength={300} placeholder="Ex.: por que a gengiva sangra ao passar fio" defaultValue={v.tema ?? ""} erro={e.tema} required />
      <Selecao name="formato" label="Formato" defaultValue={v.formato ?? "imagem"}>
        {FORMATOS.map((f) => <option key={f} value={f}>{ROTULO_FORMATO[f]}</option>)}
      </Selecao>
      <CampoTexto name="instrucao" label="Orientações (opcional)" rows={3} maxLength={1500} defaultValue={v.instrucao ?? ""} erro={e.instrucao} />
      <CampoCheck name="midia_propria" label="Vou enviar a minha foto ou o meu vídeo" dica="A equipe escreve o texto e espera o seu arquivo. No carrossel, a foto vai na capa." />
      <BotaoEnviar variante="secondary">Criar este post</BotaoEnviar>
    </form>
  );
}
