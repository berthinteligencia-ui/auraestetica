"use client";

import { useActionState, useState } from "react";
import { Check, Copy } from "lucide-react";
import { AlertaForm, BotaoEnviar, Campo } from "@/components/forms/campos";
import { Button } from "@/components/ui/button";
import { salvarCredenciaisGoogle } from "@/modules/google/actions";

export function CopiarEndereco({ valor }: { valor: string }) {
  const [copiado, setCopiado] = useState(false);
  return (
    <span className="mt-1.5 flex flex-wrap items-center gap-2">
      <code className="rounded bg-muted px-1.5 py-0.5 break-all text-foreground">{valor}</code>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          navigator.clipboard?.writeText(valor).then(
            () => setCopiado(true),
            () => {},
          )
        }
      >
        {copiado ? <Check /> : <Copy />} {copiado ? "Copiado" : "Copiar"}
      </Button>
    </span>
  );
}

export function FormCredenciais({ idAtual }: { idAtual: string | null }) {
  const [estado, enviar] = useActionState(salvarCredenciaisGoogle, {});
  const e = estado.erros ?? {};
  return (
    <form action={enviar} className="max-w-2xl space-y-4">
      <AlertaForm estado={estado} />
      <Campo name="client_id" label="ID do cliente" autoComplete="off" spellCheck={false} maxLength={200} placeholder="…apps.googleusercontent.com" defaultValue={estado.valores?.client_id ?? idAtual ?? ""} erro={e.client_id} required />
      <Campo name="client_secret" label="Chave secreta do cliente" type="password" autoComplete="off" spellCheck={false} maxLength={200} erro={e.client_secret} dica="Fica guardada com criptografia e não aparece mais na tela." required />
      <BotaoEnviar>Testar e salvar</BotaoEnviar>
    </form>
  );
}
