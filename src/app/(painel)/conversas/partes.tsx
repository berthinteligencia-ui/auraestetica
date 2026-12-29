"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, FileText, Loader2, Paperclip, Pencil, Reply, SendHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ACEITOS, MAX_DIRETO_BYTES, MAX_ENVIO_BYTES } from "@/modules/conversas/arquivo";
import { editarMensagem } from "@/modules/conversas/mensagens";
import { EscolherEmoji, ID_CAMPO, useRedacao } from "./mensagens";
import { prepararArquivo, acaoConversa, alternarTag, mudarEtapa, responderConversa, type AcaoConversa, type ResultadoConversa } from "@/modules/conversas/actions";

/** Recarrega os dados da tela a cada 4 s com a aba visível (o que está sendo digitado não se perde). */
export function AtualizarSozinho() {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => !document.hidden && router.refresh(), 4000);
    return () => clearInterval(t);
  }, [router]);
  return null;
}

export function MarcarLida({ id, naoLidas }: { id: string; naoLidas: number }) {
  useEffect(() => {
    if (naoLidas > 0 && !document.hidden) void acaoConversa(id, "ler").catch(() => {});
  }, [id, naoLidas]);
  return null;
}

/** Mantém o fim da conversa visível quando chega mensagem, sem puxar quem está lendo o histórico. */
export function Rolagem({ chave, children }: { chave: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const noFim = useRef(true);
  useEffect(() => {
    if (noFim.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [chave]);
  return (
    <div
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        noFim.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-4"
      role="log"
      aria-label="Mensagens"
      tabIndex={0}
    >
      {children}
    </div>
  );
}

/** Imagem, áudio ou PDF da mensagem. O texto vem como "[imagem] legenda". */
export function Midia({ id, mime, tamanho, texto }: { id: string; mime: string; tamanho: number | null; texto: string }) {
  const [falhou, setFalhou] = useState(false);
  const url = `/api/midia/${id}`;
  const legenda = texto.replace(/^\[[^\]]+\]\s*/, "");
  const legendaVisivel = legenda && <p className="mt-1.5 whitespace-pre-wrap break-words">{legenda}</p>;

  if (falhou)
    return (
      <div className="space-y-1.5">
        <p>{texto}</p>
        <button type="button" onClick={() => setFalhou(false)} className="text-xs font-medium underline">Arquivo indisponível. Tentar de novo</button>
      </div>
    );
  if (mime.startsWith("image/"))
    return (
      <div>
        <a href={url} target="_blank" rel="noreferrer" className="block min-h-24 min-w-32">
          {/* eslint-disable-next-line @next/next/no-img-element -- arquivo privado, servido só com login */}
          <img src={url} alt={legenda || "Imagem enviada na conversa"} loading="lazy" onError={() => setFalhou(true)} className="max-h-80 max-w-full rounded-xl object-contain" />
        </a>
        {legendaVisivel}
      </div>
    );
  if (mime.startsWith("audio/"))
    return (
      <div>
        <audio controls preload="none" src={url} onError={() => setFalhou(true)} aria-label="Áudio enviado na conversa" className="w-64 max-w-full" />
        {legendaVisivel}
      </div>
    );
  return (
    <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-2.5 font-medium hover:underline">
      <FileText className="size-6 shrink-0" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block break-words">{legenda || "Documento"}</span>
        <span className="block text-xs font-normal opacity-75">PDF{tamanho ? ` · ${tamanho >= 1048576 ? `${(tamanho / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(tamanho / 1024))} KB`}` : ""}</span>
      </span>
    </a>
  );
}

async function enviarArquivoConversa(id: string, arquivo: File, legenda: string, resposta?: string): Promise<ResultadoConversa> {
  const corpo = new FormData();
  if (arquivo.size > MAX_DIRETO_BYTES) {
    const p = await prepararArquivo(id, arquivo.size);
    if ("erro" in p) return { ok: false, erro: p.erro };
    const envio = await fetch(p.url, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: arquivo });
    if (!envio.ok) return { ok: false, erro: "O arquivo não chegou ao armazenamento. Tente de novo." };
    corpo.set("caminho", p.caminho);
    corpo.set("nome", arquivo.name);
    corpo.set("mime", arquivo.type);
  } else corpo.set("arquivo", arquivo);
  corpo.set("legenda", legenda);
  if (resposta) corpo.set("resposta", resposta);
  const r = await fetch(`/api/conversas/${id}/arquivo`, { method: "POST", body: corpo });
  return (await r.json()) as ResultadoConversa;
}

function useAcao() {
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, iniciar] = useTransition();
  const executar = (f: () => Promise<ResultadoConversa>, depois?: () => void) =>
    iniciar(async () => {
      try {
        const r = await f();
        setErro(r.ok ? null : (r.erro ?? "Não foi possível concluir."));
        if (r.ok) depois?.();
      } catch {
        setErro("Sem resposta do sistema. Tente novamente.");
      }
    });
  return { erro, pendente, executar };
}

export function AcoesConversa({ id, encerrada }: { id: string; encerrada: boolean }) {
  const { erro, pendente, executar } = useAcao();
  const botao = (acao: AcaoConversa, rotulo: string, Icone: typeof Check) => (
    <Button type="button" size="sm" variant="outline" disabled={pendente} onClick={() => executar(() => acaoConversa(id, acao))}>
      <Icone /> {rotulo}
    </Button>
  );
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {erro && <span role="alert" className="text-xs text-destructive">{erro}</span>}
      {!encerrada && botao("encerrar", "Encerrar", Check)}
    </div>
  );
}

export function Responder({ id, assinatura, avisoBot }: { id: string; assinatura: string; avisoBot: boolean }) {
  const { texto, setTexto, foco, encerrar } = useRedacao();
  const editando = foco?.tipo === "editar";
  const respostaA = foco?.tipo === "responder" ? foco.id : undefined;
  const { erro, pendente, executar } = useAcao();
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [avisoArquivo, setAvisoArquivo] = useState<string | null>(null);
  const seletor = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const escolher = (f: File | undefined) => {
    if (!f) return;
    const grande = f.size > MAX_ENVIO_BYTES;
    setAvisoArquivo(grande ? "O arquivo passa de 16 MB, o limite para envio." : null);
    setArquivo(grande ? null : f);
  };
  const inserir = (e: string) => {
    const campo = document.getElementById(ID_CAMPO) as HTMLTextAreaElement | null;
    const [de, ate] = [campo?.selectionStart ?? texto.length, campo?.selectionEnd ?? texto.length];
    setTexto(texto.slice(0, de) + e + texto.slice(ate));
    requestAnimationFrame(() => campo?.setSelectionRange(de + e.length, de + e.length));
  };
  const enviar = () => {
    if (pendente || (!arquivo && !texto.trim())) return;
    if (editando) executar(() => editarMensagem(foco.id, texto), encerrar);
    else if (arquivo) {
      executar(
        async () => {
          try {
            return await enviarArquivoConversa(id, arquivo, texto, respostaA);
          } finally {
            router.refresh();
          }
        },
        () => {
          setTexto("");
          setArquivo(null);
          encerrar();
        },
      );
    } else executar(() => responderConversa(id, texto, respostaA), () => {
        setTexto("");
        encerrar();
      });
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        enviar();
      }}
      className="space-y-1.5 border-t border-border p-3"
    >
      {(avisoArquivo ?? erro) && <p role="alert" className="text-xs text-destructive">{avisoArquivo ?? erro}</p>}
      {foco && (
        <div className="flex items-center gap-2 rounded-xl border-l-4 border-primary bg-surface-low py-1 pr-1 pl-3 text-sm">
          {editando ? <Pencil className="size-4 shrink-0" aria-hidden="true" /> : <Reply className="size-4 shrink-0" aria-hidden="true" />}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold">{editando ? "Editando mensagem" : `Respondendo a ${foco.autor}`}</p>
            <p className="truncate text-xs text-muted-foreground">{foco.texto}</p>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="Cancelar" disabled={pendente} onClick={encerrar}><X /></Button>
        </div>
      )}
      {arquivo && !editando && (
        <div className="flex items-center gap-2 rounded-xl bg-surface-low py-1 pr-1 pl-3 text-sm">
          <Paperclip className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{arquivo.name}</span>
          <Button type="button" variant="ghost" size="icon" aria-label="Remover arquivo" disabled={pendente} onClick={() => setArquivo(null)}><X /></Button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <input
          ref={seletor}
          type="file"
          accept={ACEITOS}
          className="hidden"
          onChange={(e) => {
            escolher(e.target.files?.[0]);
            e.target.value = ""; // permite escolher o mesmo arquivo de novo
          }}
        />
        <Button type="button" variant="outline" size="icon-lg" aria-label="Anexar imagem, PDF ou áudio" title="Anexar imagem, PDF ou áudio" disabled={pendente || editando} onClick={() => seletor.current?.click()}><Paperclip /></Button>
        <EscolherEmoji inserir={inserir} desativado={pendente} />
        <Textarea
          id={ID_CAMPO}
          onPaste={(e) => {
            const f = e.clipboardData.files[0];
            if (!f || pendente || editando) return;
            e.preventDefault();
            escolher(f);
          }}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && foco && !pendente) encerrar();
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              enviar();
            }
          }}
          readOnly={pendente}
          maxLength={arquivo && !editando ? 1000 : 4000}
          rows={2}
          aria-label="Mensagem"
          placeholder={arquivo && !editando ? "Legenda (opcional)" : "Escreva uma mensagem"}
          className="max-h-40 min-h-11 flex-1 resize-none"
        />
        <Button type="submit" size="lg" disabled={pendente || (!arquivo && !texto.trim())}>
          {pendente ? <Loader2 className="animate-spin" /> : <SendHorizontal />} {editando ? "Salvar" : "Enviar"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">O cliente recebe com o seu nome: <strong className="font-medium">{assinatura}</strong></p>
      {avisoBot && <p className="text-xs text-muted-foreground">O assistente continua na conversa e responde à próxima mensagem do cliente.</p>}
    </form>
  );
}

export function EtapaCliente({ clienteId, etapaId, etapas }: { clienteId: string; etapaId: string | null; etapas: { id: string; nome: string }[] }) {
  const { erro, pendente, executar } = useAcao();
  return (
    <div className="space-y-1.5">
      <label htmlFor="etapa" className="text-xs font-medium text-muted-foreground">Etapa do funil</label>
      <select id="etapa" value={etapaId ?? ""} disabled={pendente} onChange={(e) => { const v = e.target.value; executar(() => mudarEtapa(clienteId, v)); }} className="h-10 w-full rounded-xl border border-input bg-surface-low px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-primary/15">
        {!etapaId && <option value="" disabled>Sem etapa</option>}
        {etapas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
      </select>
      {erro && <p role="alert" className="text-xs text-destructive">{erro}</p>}
    </div>
  );
}

export function TagsCliente({ clienteId, tags, marcadas }: { clienteId: string; tags: { id: string; nome: string }[]; marcadas: string[] }) {
  const { erro, pendente, executar } = useAcao();
  if (!tags.length) return null;
  return (
    <fieldset className="space-y-1.5" disabled={pendente}>
      <legend className="text-xs font-medium text-muted-foreground">Tags</legend>
      <div className="flex flex-wrap gap-1.5">
        {tags.map((t) => {
          const ligada = marcadas.includes(t.id);
          return (
            <button key={t.id} type="button" aria-pressed={ligada} onClick={() => executar(() => alternarTag(clienteId, t.id, !ligada))} className={cn("rounded-full px-2.5 py-1 text-xs font-medium transition-colors", ligada ? "bg-primary text-primary-foreground" : "bg-surface-low text-muted-foreground hover:text-foreground")}>
              {t.nome}
            </button>
          );
        })}
      </div>
      {erro && <p role="alert" className="text-xs text-destructive">{erro}</p>}
    </fieldset>
  );
}
