"use client";

import { useActionState, useState } from "react";
import { Trash2 } from "lucide-react";
import { AlertaForm, BotaoEnviar } from "@/components/forms/campos";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { EstadoAcao } from "@/lib/acoes";
import { cn } from "@/lib/utils";

export type AcaoExclusao = (estado: EstadoAcao, fd: FormData) => Promise<EstadoAcao>;

/** Botão com janela de confirmação para excluir cadastros na lista ou na tela de edição. */
export function BotaoExcluir({
  acao,
  nomeItem,
  titulo = "Excluir cadastro",
  descricaoExtra,
  modo = "icone",
}: {
  acao: AcaoExclusao;
  nomeItem: string;
  titulo?: string;
  descricaoExtra?: string;
  modo?: "icone" | "botao";
}) {
  const [aberto, setAberto] = useState(false);
  const [estado, enviar] = useActionState(acao, {});

  return (
    <Dialog open={aberto} onOpenChange={setAberto}>
      <DialogTrigger
        render={
          modo === "icone" ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Excluir ${nomeItem}`}
              title={`Excluir ${nomeItem}`}
              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            />
          ) : (
            <Button type="button" variant="destructive" />
          )
        }
      >
        <Trash2 className="size-4" aria-hidden="true" />
        {modo === "botao" && <span>{titulo}</span>}
      </DialogTrigger>

      <DialogContent className="rounded-2xl p-6 sm:max-w-md">
        <form action={enviar} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle className="font-heading text-lg font-semibold">{titulo}</DialogTitle>
            <DialogDescription>
              Tem certeza que deseja excluir <strong className="text-foreground">{nomeItem}</strong>? Esta ação não pode ser
              desfeita.
              {descricaoExtra && <span className="mt-2 block">{descricaoExtra}</span>}
            </DialogDescription>
          </DialogHeader>

          <AlertaForm estado={estado} />

          <DialogFooter className="-mx-6 -mb-6 rounded-b-2xl px-6 py-4">
            <DialogClose render={<Button type="button" variant="outline" />}>Cancelar</DialogClose>
            <BotaoEnviar variante="destructive">Confirmar exclusão</BotaoEnviar>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Bloco dedicado na tela de edição para evitar exclusões por clique acidental. */
export function ZonaExclusao({
  acao,
  nomeItem,
  titulo,
  descricao,
  descricaoExtra,
  className,
}: {
  acao: AcaoExclusao;
  nomeItem: string;
  titulo: string;
  descricao: string;
  descricaoExtra?: string;
  className?: string;
}) {
  return (
    <section
      aria-label={titulo}
      className={cn(
        "flex flex-col justify-between gap-4 rounded-2xl border border-destructive/25 bg-card p-5 sm:flex-row sm:items-center",
        className,
      )}
    >
      <div className="space-y-1">
        <h2 className="font-heading text-base font-semibold text-foreground">{titulo}</h2>
        <p className="text-xs leading-relaxed text-muted-foreground">{descricao}</p>
      </div>
      <div className="shrink-0">
        <BotaoExcluir
          acao={acao}
          nomeItem={nomeItem}
          titulo={titulo}
          descricaoExtra={descricaoExtra}
          modo="botao"
        />
      </div>
    </section>
  );
}
