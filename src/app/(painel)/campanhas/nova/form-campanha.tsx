"use client";

import { useActionState, useState } from "react";
import { AlertaForm, BotaoEnviar, Campo, CampoTexto, Selecao } from "@/components/forms/campos";
import { Button } from "@/components/ui/button";
import type { EstadoAcao } from "@/lib/acoes";
import { criarCampanha, previaPublico, type EstadoPrevia } from "@/modules/crm/actions";
import { RODAPE_OPTOUT, ROTULO_TIPO_CAMPANHA, TIPOS_CAMPANHA, textoDaCampanha } from "@/modules/crm/schema";

export function FormCampanha({ tags }: { tags: { id: string; nome: string }[] }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(criarCampanha, {});
  const [previa, calcular, calculando] = useActionState<EstadoPrevia, FormData>(previaPublico, {});
  const v = estado.valores;
  const e = estado.erros ?? {};
  const [tipo, setTipo] = useState(v?.tipo ?? "avulsa");
  const [mensagem, setMensagem] = useState(v?.mensagem ?? "Olá, {nome_cliente}! ");
  const marcadas = new Set((v?._tag_ids ?? "").split(",").filter(Boolean));

  return (
    <form action={enviar} className="space-y-5">
      <AlertaForm estado={estado} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo name="nome" label="Nome da campanha (uso interno)" maxLength={120} defaultValue={v?.nome ?? ""} erro={e.nome} required />
        <Selecao name="tipo" label="Tipo" value={tipo} onChange={(ev) => setTipo(ev.target.value)} erro={e.tipo}>
          {TIPOS_CAMPANHA.map((t) => <option key={t} value={t}>{ROTULO_TIPO_CAMPANHA[t]}</option>)}
        </Selecao>
      </div>

      <fieldset className="space-y-3 rounded-lg border p-4">
        <legend className="px-1 text-sm font-medium">Quem recebe</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <Selecao name="status" label="Status do cliente" defaultValue={v?.status ?? ""}>
            <option value="">Qualquer</option>
            <option value="lead">Lead</option>
            <option value="ativo">Ativo</option>
            <option value="inativo">Inativo</option>
          </Selecao>
          {(tipo === "retorno" || tipo === "reativacao") && (
            <Campo name="dias_sem_visita" label="Sem voltar há (dias)" type="number" min={1} max={3650} inputMode="numeric" defaultValue={v?.dias_sem_visita ?? "90"} erro={e.dias_sem_visita} dica="Última consulta concluída e nenhuma futura marcada." />
          )}
          {tipo === "aniversario" && (
            <Selecao name="aniversario" label="Aniversário" defaultValue={v?.aniversario ?? "hoje"} erro={e.aniversario}>
              <option value="hoje">Hoje</option>
              <option value="mes">No mês</option>
            </Selecao>
          )}
        </div>
        {tags.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Com alguma das tags</p>
            <div className="flex flex-wrap gap-3">
              {tags.map((t) => (
                <label key={t.id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" name="tag_ids" value={t.id} defaultChecked={marcadas.has(t.id)} className="size-4 rounded border-input" /> {t.nome}
                </label>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="secondary" formAction={calcular} formNoValidate disabled={calculando}>Ver quantos receberiam</Button>
          {previa.erro && <span role="alert" className="text-sm text-destructive">{previa.erro}</span>}
          {previa.total !== undefined && (
            <span role="status" className="text-sm">
              <strong>{previa.elegiveis}</strong> receberiam · {previa.total} no segmento
              {!!previa.optOut && ` · ${previa.optOut} pediram para sair`}
              {!!previa.semConsentimento && ` · ${previa.semConsentimento} sem consentimento de marketing`}
            </span>
          )}
        </div>
      </fieldset>

      <div className="space-y-2">
        <CampoTexto name="mensagem" label="Mensagem" rows={6} maxLength={800} value={mensagem} onChange={(ev) => setMensagem(ev.target.value)} erro={e.mensagem} dica="Variável disponível: {nome_cliente}. O rodapé de descadastro é adicionado automaticamente." />
        <div className="rounded-lg bg-muted/50 p-3 text-sm">
          <p className="mb-1 text-xs font-medium text-muted-foreground">Prévia (como a mensagem será enviada)</p>
          <p className="whitespace-pre-wrap">{textoDaCampanha(mensagem, "Mariana Souza")}</p>
          <p className="sr-only">{RODAPE_OPTOUT}</p>
        </div>
      </div>

      <Campo name="agendada_para" label="Enviar a partir de (opcional)" type="datetime-local" defaultValue={v?.agendada_para ?? ""} erro={e.agendada_para} dica="Vazio = começa assim que for iniciada. Sempre respeita o horário silencioso e o limite diário de envios." />
      <BotaoEnviar>Salvar como rascunho</BotaoEnviar>
    </form>
  );
}
