"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatarTelefone } from "@/lib/formatos/telefone";
import { cn } from "@/lib/utils";
import { adicionarNumero, mudarEventos, removerNumero, testarNumero, type Retorno } from "@/modules/alertas/actions";
import { EVENTOS, ROTULO_EVENTO, type Evento, type NumeroAlerta } from "@/modules/alertas/utils";

function Marcas({ marcados, mudar }: { marcados: Evento[]; mudar: (e: Evento[]) => void }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
      {EVENTOS.map((e) => (
        <label key={e} className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-primary" checked={marcados.includes(e)} onChange={(ev) => mudar(ev.target.checked ? [...marcados, e] : marcados.filter((x) => x !== e))} />
          {ROTULO_EVENTO[e]}
        </label>
      ))}
    </div>
  );
}

export function Alertas({ numeros }: { numeros: NumeroAlerta[] }) {
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [eventos, setEventos] = useState<Evento[]>([...EVENTOS]);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [pendente, iniciar] = useTransition();

  const executar = (f: () => Promise<Retorno>, sucesso: string, depois?: () => void) =>
    iniciar(async () => {
      setAviso(null);
      try {
        const r = await f();
        setAviso({ ok: r.ok, texto: r.ok ? sucesso : (r.erro ?? "Não foi possível concluir.") });
        if (r.ok) depois?.();
      } catch {
        setAviso({ ok: false, texto: "Sem resposta do sistema. Tente novamente." });
      }
    });

  return (
    <section className="space-y-4 rounded-2xl bg-card p-5 ring-1 ring-border/80">
      <div>
        <h2 className="text-base font-semibold">Quem recebe os avisos</h2>
        <p className="text-sm text-muted-foreground">Cadastre os WhatsApps da equipe. O número da clínica envia o aviso para eles em até 1 minuto. Quando um cliente espera a equipe, basta responder o aviso pelo WhatsApp: o assistente repassa ao cliente e confirma o agendamento.</p>
      </div>

      <fieldset disabled={pendente} className="space-y-4">
        {numeros.length > 0 && (
          <ul className="divide-y divide-border">
            {numeros.map((n) => (
              <li key={n.id} className="space-y-2 py-3 first:pt-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 text-sm">
                    <strong>{n.nome}</strong> <span className="text-muted-foreground">{formatarTelefone(n.telefone)}</span>
                  </p>
                  <Button type="button" variant="outline" size="sm" onClick={() => executar(() => testarNumero(n.id), `Teste enviado para ${n.nome}.`)}>Enviar teste</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => window.confirm(`Parar de avisar ${n.nome}?`) && executar(() => removerNumero(n.id), "Número removido.")}>Remover</Button>
                </div>
                <Marcas marcados={n.eventos} mudar={(e) => executar(() => mudarEventos(n.id, e), "Avisos atualizados.")} />
              </li>
            ))}
          </ul>
        )}

        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            executar(() => adicionarNumero({ nome, telefone, eventos }), "Número adicionado.", () => {
              setNome("");
              setTelefone("");
              setEventos([...EVENTOS]);
            });
          }}
          className="space-y-3 rounded-xl bg-surface-low p-4"
        >
          <div className="flex flex-wrap gap-3">
            <div className="min-w-40 flex-1 space-y-1.5">
              <Label htmlFor="alerta-nome">Nome</Label>
              <Input id="alerta-nome" required maxLength={60} placeholder="Ex.: Recepção" value={nome} onChange={(e) => setNome(e.target.value)} />
            </div>
            <div className="min-w-40 flex-1 space-y-1.5">
              <Label htmlFor="alerta-telefone">WhatsApp com DDD</Label>
              <Input id="alerta-telefone" required inputMode="tel" maxLength={30} placeholder="(73) 99999-9999" value={telefone} onChange={(e) => setTelefone(e.target.value)} />
            </div>
          </div>
          <Marcas marcados={eventos} mudar={setEventos} />
          <Button type="submit">{pendente && <Loader2 className="animate-spin" />} Adicionar número</Button>
        </form>
      </fieldset>

      {aviso && <p role={aviso.ok ? "status" : "alert"} className={cn("rounded-xl px-3 py-2 text-sm", aviso.ok ? "bg-success-container text-on-success-container" : "bg-destructive/10 text-destructive")}>{aviso.texto}</p>}
    </section>
  );
}
