"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { buscarModelos, removerChave, salvarIa } from "@/modules/agente/actions";
import { DADOS_PROVEDOR, PROVEDORES, type ModeloIa, type Provedor } from "@/modules/agente/ia";

export function FormIa({ provedorAtual, modeloAtual, chaves }: { provedorAtual: Provedor; modeloAtual: string; chaves: Partial<Record<Provedor, string>> }) {
  const [provedor, setProvedor] = useState(provedorAtual);
  const [chave, setChave] = useState("");
  const [modelos, setModelos] = useState<ModeloIa[]>([]);
  const [modelo, setModelo] = useState(chaves[provedorAtual] ? modeloAtual : "");
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [fazendo, setFazendo] = useState<"buscar" | "salvar" | "remover" | null>(null);
  const [, iniciar] = useTransition();
  const router = useRouter();
  const dados = DADOS_PROVEDOR[provedor];
  const salva = chaves[provedor];
  const opcoes = modelo && !modelos.some((m) => m.id === modelo) ? [{ id: modelo, nome: modelo }, ...modelos] : modelos;

  const executar = (o: NonNullable<typeof fazendo>, f: () => Promise<void>) => {
    setFazendo(o);
    setAviso(null);
    iniciar(async () => {
      try {
        await f();
      } catch {
        setAviso({ ok: false, texto: "Sem resposta do sistema. Tente novamente." });
      } finally {
        setFazendo(null);
      }
    });
  };
  const buscar = (p: Provedor, atual: string) =>
    executar("buscar", async () => {
      const r = await buscarModelos(p, chave);
      if (r.erro) return setAviso({ ok: false, texto: r.erro });
      setModelos(r.modelos);
      if (!r.modelos.some((m) => m.id === atual)) setModelo(DADOS_PROVEDOR[p].sugeridos.find((s) => r.modelos.some((m) => m.id === s)) ?? "");
    });
  const trocar = (p: Provedor) => {
    if (p === provedor) return;
    setProvedor(p);
    setChave("");
    setModelos([]);
    setModelo(p === provedorAtual && chaves[p] ? modeloAtual : "");
    setAviso(null);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        executar("salvar", async () => {
          const r = await salvarIa(provedor, chave, modelo);
          setAviso({ ok: r.ok, texto: r.ok ? `${dados.rotulo} testado e salvo.` : (r.erro ?? "Não foi possível salvar.") });
          if (r.ok) {
            setChave("");
            router.refresh();
          }
        });
      }}
      className="max-w-2xl space-y-4 rounded-2xl bg-card p-5 ring-1 ring-border/80"
    >
      <fieldset disabled={fazendo !== null} className="space-y-4">
        <legend className="mb-3 text-base font-semibold">Inteligência artificial</legend>
        <div role="radiogroup" aria-label="Escolha a IA" className="inline-flex rounded-full bg-surface-low p-1">
          {PROVEDORES.map((p) => (
            <label key={p} className={cn("cursor-pointer rounded-full px-4 py-1.5 text-sm font-medium has-focus-visible:ring-3 has-focus-visible:ring-primary/30", p === provedor ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              <input type="radio" name="provedor" value={p} checked={p === provedor} onChange={() => trocar(p)} className="sr-only" />
              {DADOS_PROVEDOR[p].rotulo}
            </label>
          ))}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="chave-ia">Chave de API do {dados.rotulo}</Label>
          <Input id="chave-ia" type="password" autoComplete="off" spellCheck={false} maxLength={300} value={chave} onChange={(e) => setChave(e.target.value)} placeholder={salva ? `Chave salva (termina em ${salva}). Cole outra para trocar` : "Cole a chave aqui"} />
          <p className="text-xs text-muted-foreground">
            <a href={dados.ondeCriar} target="_blank" rel="noreferrer" className="font-medium text-primary underline">Criar uma chave</a> na conta da {dados.empresa}. O uso é cobrado por ela.
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="modelo-ia">Modelo</Label>
          <div className="flex flex-wrap gap-2">
            <select id="modelo-ia" value={modelo} onChange={(e) => setModelo(e.target.value)} disabled={!opcoes.length} className="h-10 min-w-0 flex-1 rounded-xl border border-input bg-surface-low px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-primary/15 disabled:opacity-60">
              <option value="" disabled>{opcoes.length ? "Escolha o modelo" : "Busque os modelos da sua conta"}</option>
              {opcoes.map((m) => <option key={m.id} value={m.id}>{m.nome === m.id ? m.id : `${m.nome} (${m.id})`}</option>)}
            </select>
            <Button type="button" variant="outline" size="lg" disabled={!chave.trim() && !salva} onClick={() => buscar(provedor, modelo)}>
              {fazendo === "buscar" && <Loader2 className="animate-spin" />} Buscar modelos
            </Button>
          </div>
        </div>

        {aviso && <p role={aviso.ok ? "status" : "alert"} className={cn("rounded-xl px-3 py-2 text-sm", aviso.ok ? "bg-success-container text-on-success-container" : "bg-destructive/10 text-destructive")}>{aviso.texto}</p>}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!modelo || (!chave.trim() && !salva)}>
            {fazendo === "salvar" && <Loader2 className="animate-spin" />} {fazendo === "salvar" ? "Testando…" : "Testar e salvar"}
          </Button>
          {salva && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                if (!window.confirm(`Remover a chave do ${dados.rotulo}?${provedor === provedorAtual ? " O assistente será desligado." : ""}`)) return;
                executar("remover", async () => {
                  const r = await removerChave(provedor);
                  setAviso({ ok: r.ok, texto: r.ok ? "Chave removida." : (r.erro ?? "Não foi possível remover.") });
                  router.refresh();
                });
              }}
            >
              Remover chave
            </Button>
          )}
        </div>
      </fieldset>
    </form>
  );
}
