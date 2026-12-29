"use client";

import { useActionState } from "react";
import { BotaoEnviar } from "@/components/forms/campos";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { importarClientes, type EstadoImportacao } from "@/modules/crm/actions";

export function FormImportar() {
  const [estado, enviar] = useActionState<EstadoImportacao, FormData>(importarClientes, {});
  return (
    <div className="space-y-4">
      <form action={enviar} className="space-y-3">
        {estado.erro && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{estado.erro}</p>}
        <div className="space-y-1.5">
          <Label htmlFor="arquivo">Arquivo CSV</Label>
          <Input id="arquivo" name="arquivo" type="file" accept=".csv,text/csv" required />
        </div>
        <BotaoEnviar>Importar</BotaoEnviar>
      </form>
      {estado.concluido && (
        <div role="status" className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <p className="font-medium">{estado.importados} cliente(s) importado(s){estado.jaExistiam ? `; ${estado.jaExistiam} já existiam (telefone repetido) e foram mantidos` : ""}.</p>
          {!!estado.erros?.length && (
            <>
              <p>{estado.erros.length} linha(s) não importada(s):</p>
              <ul className="max-h-60 list-disc space-y-0.5 overflow-auto pl-5">
                {estado.erros.map((e, i) => <li key={i}>Linha {e.linha}: {e.motivo}</li>)}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
