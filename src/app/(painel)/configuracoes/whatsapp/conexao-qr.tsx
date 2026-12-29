"use client";

import { useEffect, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { conectarWhatsapp, consultarWhatsapp, desconectarWhatsapp } from "@/modules/whatsapp/actions";
import { ROTULO_STATUS_WHATSAPP, type SituacaoWhatsapp } from "@/modules/whatsapp/utils";

const INTERVALO_MS = 2000; // o QR code muda a cada ~20 s

export function ConexaoQr({ inicial }: { inicial: SituacaoWhatsapp }) {
  const [e, setE] = useState(inicial);
  const [telefone, setTelefone] = useState("");
  const [falhaConsulta, setFalhaConsulta] = useState(false);
  const [pendente, iniciar] = useTransition();

  // Enquanto conecta: consulta uma vez por vez, só com a aba visível. O servidor encerra quando o código expira.
  useEffect(() => {
    if (e.status !== "conectando") return;
    let ativo = true;
    let timer: ReturnType<typeof setTimeout>;
    const ciclo = async () => {
      if (!document.hidden) {
        try {
          const r = await consultarWhatsapp();
          if (!ativo) return;
          setE(r);
          setFalhaConsulta(false);
        } catch {
          if (!ativo) return;
          setFalhaConsulta(true);
        }
      }
      if (ativo) timer = setTimeout(ciclo, INTERVALO_MS);
    };
    timer = setTimeout(ciclo, INTERVALO_MS);
    return () => {
      ativo = false;
      clearTimeout(timer);
    };
  }, [e.status]);

  const executar = (f: () => Promise<SituacaoWhatsapp>) =>
    iniciar(async () => {
      try {
        setE(await f());
      } catch {
        setE((a) => ({ ...a, erro: "Falha na operação. Tente novamente." }));
      }
    });
  const temCodigo = Boolean(e.qrcode || e.paircode);

  return (
    <section className="space-y-4 rounded-2xl bg-card p-5 ring-1 ring-border/80">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold">Número da clínica</h2>
        <Badge variant={e.status === "conectado" ? "default" : "secondary"}>{e.status === "conectando" && temCodigo ? "Aguardando leitura" : ROTULO_STATUS_WHATSAPP[e.status]}</Badge>
      </div>

      {e.erro && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{e.erro}</p>}
      {falhaConsulta && <p className="text-sm text-muted-foreground">Sem resposta do sistema. Tentando de novo…</p>}

      {e.status === "conectado" && (
        <>
          <p className="text-sm">
            <strong>{e.numero ? `+${e.numero}` : "Número conectado"}</strong>
            {e.nomePerfil && <span className="text-muted-foreground"> · {e.nomePerfil}</span>}
          </p>
          <Button type="button" variant="outline" disabled={pendente} onClick={() => executar(desconectarWhatsapp)}>
            {pendente && <Loader2 className="animate-spin" />} Desconectar
          </Button>
        </>
      )}

      {e.status === "conectando" && (
        <div className="space-y-3">
          {e.qrcode && (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- imagem gerada no servidor (data URL) */}
              <img src={e.qrcode} alt="QR code para conectar o WhatsApp" className="size-64 rounded-lg border bg-white p-2" />
              <ol className="list-inside list-decimal text-sm text-muted-foreground">
                <li>No celular, abra o WhatsApp e toque em <strong>Aparelhos conectados</strong>.</li>
                <li>Toque em <strong>Conectar um aparelho</strong> e aponte a câmera para este código.</li>
              </ol>
            </>
          )}
          {e.paircode && (
            <p className="text-sm">
              <span className="rounded bg-muted px-2 py-1 font-mono text-lg tracking-widest">{e.paircode}</span>
              <span className="mt-2 block text-muted-foreground">No WhatsApp: Aparelhos conectados → Conectar um aparelho → “Conectar com número de telefone”.</span>
            </p>
          )}
          {!temCodigo && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Falando com o WhatsApp…</p>}
          <Button type="button" variant="ghost" size="sm" disabled={pendente} onClick={() => executar(desconectarWhatsapp)}>Cancelar</Button>
        </div>
      )}

      {e.status === "desconectado" && (
        <div className="flex flex-wrap items-end gap-4">
          <Button type="button" disabled={pendente} onClick={() => executar(() => conectarWhatsapp())}>
            {pendente && <Loader2 className="animate-spin" />} Conectar com QR code
          </Button>
          <div className="space-y-1.5">
            <Label htmlFor="telefone-pareamento" className="text-xs text-muted-foreground">Sem câmera? Use o número da clínica</Label>
            <div className="flex gap-2">
              <Input id="telefone-pareamento" inputMode="tel" placeholder="5511999999999" value={telefone} onChange={(ev) => setTelefone(ev.target.value)} className="w-44" />
              <Button type="button" variant="outline" disabled={pendente || telefone.replace(/\D/g, "").length < 12} onClick={() => executar(() => conectarWhatsapp(telefone))}>Gerar código</Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
