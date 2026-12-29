"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Copy, Download, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ativarWidget, desativarWidget, enviarWidget, type RetornoWidget } from "@/modules/widget/actions";
import { LINK_SCRIPTABLE, montarArquivo, NOME_ARQUIVO } from "@/modules/widget/script";

function baixar(script: string) {
  const url = URL.createObjectURL(new Blob([montarArquivo(script)], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = NOME_ARQUIVO;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function PainelWidget({ script, uso, numeros }: { script: string | null; uso: string | null; numeros: { id: string; nome: string; telefone: string }[] }) {
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [fazendo, iniciar] = useTransition();
  const router = useRouter();
  const executar = (f: () => Promise<RetornoWidget>, sucesso: string) => {
    setAviso(null);
    iniciar(async () => {
      try {
        const r = await f();
        setAviso({ ok: r.ok, texto: r.ok ? sucesso : (r.erro ?? "Não foi possível concluir.") });
        if (r.ok) router.refresh();
      } catch {
        setAviso({ ok: false, texto: "Sem resposta do sistema. Tente novamente." });
      }
    });
  };

  return (
    <section className="space-y-4 rounded-2xl bg-card p-5 text-sm ring-1 ring-border/80">
      {!script ? (
        <>
          <p className="text-muted-foreground">Crie o código do widget e envie para o iPhone de quem responde aos pedidos.</p>
          <Button disabled={fazendo} onClick={() => executar(ativarWidget, "Widget criado. Agora envie para o iPhone.")}>{fazendo && <Loader2 className="animate-spin" />} Criar widget</Button>
        </>
      ) : (
        <>
          <div>
            <h2 className="text-base font-semibold">Enviar para o iPhone</h2>
            <p className="text-muted-foreground">A pessoa recebe no WhatsApp o passo a passo e, em seguida, o código para colar no app Scriptable.</p>
          </div>
          {numeros.length === 0 && <p className="text-muted-foreground">Nenhum número cadastrado. Adicione em Configurações → WhatsApp ou copie o código abaixo.</p>}
          <ul className="space-y-2">
            {numeros.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center justify-between gap-2">
                <span><span className="font-medium">{n.nome}</span> <span className="text-muted-foreground">{n.telefone}</span></span>
                <Button size="sm" disabled={fazendo} onClick={() => executar(() => enviarWidget(n.id), `Enviado para ${n.nome}.`)}>
                  {fazendo ? <Loader2 className="animate-spin" /> : <Send />} Enviar por WhatsApp
                </Button>
              </li>
            ))}
          </ul>
          <div className="space-y-2 border-t pt-4">
            <h2 className="text-base font-semibold">Baixar o widget</h2>
            <p className="text-muted-foreground">
              Passe o arquivo para o iPhone (AirDrop, e-mail ou iCloud) e abra com o <a href={LINK_SCRIPTABLE} target="_blank" rel="noreferrer" className="font-medium text-primary underline">Scriptable</a>. Ele dá acesso aos avisos da clínica: não repasse a outras pessoas.
            </p>
            <Button onClick={() => { baixar(script); setAviso({ ok: true, texto: "Arquivo baixado." }); }}><Download /> Baixar widget</Button>
          </div>
          <p className="text-muted-foreground">{uso ? `Última leitura por um iPhone: ${uso}.` : "Nenhum iPhone leu os dados ainda."}</p>
          <div className="flex flex-wrap gap-2 border-t pt-4">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                navigator.clipboard?.writeText(script).then(
                  () => setAviso({ ok: true, texto: "Código copiado." }),
                  () => setAviso({ ok: false, texto: "O navegador não deixou copiar." }),
                )
              }
            >
              <Copy /> Copiar código
            </Button>
            <Button variant="outline" size="sm" disabled={fazendo} onClick={() => window.confirm("Criar um código novo? Os iPhones com o código atual param de receber os dados.") && executar(ativarWidget, "Código novo criado. Envie de novo para os iPhones.")}>Trocar código</Button>
            <Button variant="ghost" size="sm" disabled={fazendo} onClick={() => window.confirm("Desativar o widget em todos os iPhones?") && executar(desativarWidget, "Widget desativado.")}>Desativar</Button>
          </div>
        </>
      )}
      {aviso && <p role={aviso.ok ? "status" : "alert"} className={`rounded-xl px-3 py-2 ${aviso.ok ? "bg-success-container text-on-success-container" : "bg-destructive/10 text-destructive"}`}>{aviso.texto}</p>}
    </section>
  );
}
