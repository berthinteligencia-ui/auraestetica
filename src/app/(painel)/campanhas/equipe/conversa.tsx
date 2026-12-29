"use client";

import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ImagePlus, Loader2, SendHorizontal, Sparkles, X } from "lucide-react";
import { AlertaForm, BotaoEnviar } from "@/components/forms/campos";
import { Button } from "@/components/ui/button";
import type { EstadoAcao } from "@/lib/acoes";
import { cn } from "@/lib/utils";
import { conversarComAgente, criarPost } from "@/modules/marketing/actions";
import { AGENTES_CONVERSA, custo, DADOS_AGENTE, MAX_IMAGENS_CONVERSA, ROTULO_FORMATO, type AgenteConversa, type Proposta } from "@/modules/marketing/tipos";

import { emTexto, reduzirImagem } from "./reduzir-imagem";

type Fala = { de: "pessoa" | "agente"; texto: string; proposta?: Proposta | null; miniaturas?: string[] };
type Anexada = { foto: Blob; miniatura: string };
const GUARDAR = 40;

const SUGESTOES: Record<AgenteConversa, string[]> = {
  estrategista: ["O que postar esta semana?", "Quantos posts por semana valem a pena?", "Monte um carrossel de mitos e verdades"],
  redator: ["Como começar uma legenda que prende?", "Quais hashtags usar?", "Crie um carrossel com 5 cuidados do dia a dia"],
  diretor: ["Crie uma imagem sobre prevenção", "Crie um vídeo calmo da recepção da clínica", "Que tipo de foto funciona melhor?"],
  revisor: ["Posso postar antes e depois?", "O que não posso prometer em um post?", "Posso divulgar preço?"],
  analista: ["O que está funcionando no perfil?", "Quais números devo acompanhar?", "Qual o melhor horário para postar?"],
};

// a conversa fica neste navegador; se ele bloquear o armazenamento, vale só enquanto a página estiver aberta
const memoria = new Map<string, string>();
/** as fotos inteiras das últimas imagens enviadas: só enquanto a página estiver aberta */
const fotosEnviadas = new Map<string, Blob[]>();
const ouvintes = new Set<() => void>();
const ler = (k: string) => {
  if (memoria.has(k)) return memoria.get(k)!;
  try {
    return localStorage.getItem(k) ?? "[]";
  } catch {
    return "[]";
  }
};
const guardar = (k: string, falas: Fala[]) => {
  const v = JSON.stringify(falas.slice(-GUARDAR));
  memoria.set(k, v);
  try {
    localStorage.setItem(k, v);
  } catch {}
  ouvintes.forEach((f) => f());
};
const assinar = (f: () => void) => {
  ouvintes.add(f);
  return () => void ouvintes.delete(f);
};
const abrir = (v: string): Fala[] => {
  try {
    const x: unknown = JSON.parse(v);
    return Array.isArray(x) ? (x as Fala[]).filter((f) => typeof f?.texto === "string") : [];
  } catch {
    return [];
  }
};

function CartaoProposta({ p, fotos = [] }: { p: Proposta; fotos?: Blob[] }) {
  const [foto, foto2] = fotos;
  const montagem = Boolean(p.montagem && p.formato === "imagem" && foto2);
  const [estado, enviar] = useActionState<EstadoAcao, FormData>((antes, fd) => {
    if (foto && fd.get("usar_foto") === "on") {
      fd.set("foto", foto, "foto.jpg");
      if (montagem) fd.set("foto2", foto2, "foto2.jpg");
    }
    return criarPost(antes, fd);
  }, {});
  const aceitaFoto = foto && p.formato !== "reel";
  return (
    <form action={enviar} className="mt-3 space-y-3 rounded-xl bg-card p-3 ring-1 ring-border/80">
      <AlertaForm estado={estado} />
      <div>
        <p className="text-xs font-medium text-muted-foreground">{ROTULO_FORMATO[p.formato]}</p>
        <p className="font-semibold">{p.tema}</p>
        {p.interno && <p className="mt-1 text-xs font-medium text-warning">Uso interno: fica no acervo da clínica e não será publicado.</p>}
        {p.instrucao && <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{p.instrucao}</p>}
      </div>
      {(["tema", "formato", "instrucao"] as const).map((k) => <input key={k} type="hidden" name={k} value={p[k]} />)}
      {p.interno && <input type="hidden" name="interno" value="on" />}
      {aceitaFoto && (
        <label className="flex items-start gap-2">
          <input type="checkbox" name="usar_foto" defaultChecked={p.usar_foto === true} className="mt-0.5 size-4" />
          <span>{montagem ? "Montar as minhas duas fotos lado a lado" : p.formato === "carrossel" ? "Usar a minha foto na capa" : "Usar a minha foto no post"}<span className="block text-xs text-muted-foreground">{montagem ? "A primeira que você enviou é o antes; a segunda, o depois. Elas não são retocadas." : "É a primeira imagem do seu último envio."} Assim, não há custo de imagem.</span></span>
        </label>
      )}
      <BotaoEnviar><Sparkles /> Criar {p.formato === "reel" ? "vídeo" : p.formato}</BotaoEnviar>
      <p className="text-xs text-muted-foreground">{p.formato === "carrossel" ? `Com foto na capa, custa cerca de ${custo(p.formato)}; sem a chave do Gemini, a capa sai só com texto.` : `Custa cerca de ${custo(p.formato)} na sua conta do Gemini.`} {p.interno ? "Este material não será publicado." : "Nada é publicado sem aprovação."}</p>
    </form>
  );
}

function Miniaturas({ urls }: { urls: string[] }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <div className="mb-2 flex flex-wrap gap-2">{urls.map((u, i) => <img key={i} src={u} alt={`Imagem ${i + 1} enviada`} className="size-20 rounded-lg object-cover" />)}</div>;
}

export function Conversa({ clinicaId }: { clinicaId: string }) {
  const [agente, setAgente] = useState<AgenteConversa>("estrategista");
  const [texto, setTexto] = useState("");
  const [esperando, setEsperando] = useState<AgenteConversa | null>(null);
  const [erro, setErro] = useState("");
  const chave = `marketing-conversa:${clinicaId}:${agente}`;
  const falas = abrir(useSyncExternalStore(assinar, () => ler(chave), () => "[]"));
  const [anexadas, setAnexadas] = useState<Anexada[]>([]);
  const [preparando, setPreparando] = useState(false);
  const seletor = useRef<HTMLInputElement>(null);
  const lista = useRef<HTMLDivElement>(null);
  useEffect(() => {
    lista.current?.scrollTo({ top: lista.current.scrollHeight });
  }, [falas.length, esperando, agente]);

  const anexar = async (arquivos: File[]) => {
    if (!arquivos.length) return;
    setErro("");
    const cabem = arquivos.slice(0, MAX_IMAGENS_CONVERSA - anexadas.length);
    setPreparando(true);
    try {
      const novas: Anexada[] = [];
      for (const a of cabem) novas.push({ foto: await reduzirImagem(a, 1600, 0.82), miniatura: await emTexto(await reduzirImagem(a, 160, 0.6)) });
      setAnexadas((x) => [...x, ...novas].slice(0, MAX_IMAGENS_CONVERSA));
      if (cabem.length < arquivos.length) setErro(`São até ${MAX_IMAGENS_CONVERSA} imagens por mensagem.`);
    } catch {
      setErro("Não foi possível abrir esta imagem. Use JPG, PNG ou WebP.");
    } finally {
      setPreparando(false);
      if (seletor.current) seletor.current.value = "";
    }
  };

  const perguntar = async (pergunta: string) => {
    const t = pergunta.trim() || (anexadas.length ? "O que você acha desta imagem?" : "");
    if (!t || esperando || preparando) return;
    setErro("");
    setEsperando(agente);
    const novas: Fala[] = [...falas, { de: "pessoa", texto: t, ...(anexadas.length ? { miniaturas: anexadas.map((a) => a.miniatura) } : {}) }];
    // sem imagem nova, as últimas seguem junto: dá para continuar falando delas
    const antes = fotosEnviadas.get(chave) ?? [];
    const fotos = anexadas.length ? anexadas.map((a) => a.foto) : antes;
    const fd = new FormData();
    fotos.forEach((f, i) => fd.append("imagem", f, `imagem-${i + 1}.jpg`));
    fotosEnviadas.set(chave, fotos);
    setAnexadas([]);
    guardar(chave, novas);
    setTexto("");
    try {
      // propostas e imagens antigas vão como texto, para o agente lembrar
      const r = await conversarComAgente(agente, novas.slice(-20).map((f) => ({ de: f.de, texto: f.proposta ? `${f.texto}\n[Proposta mostrada: ${f.proposta.formato} · ${f.proposta.tema}]` : f.miniaturas ? `${f.texto}\n[Enviou ${f.miniaturas.length} imagem(ns)]` : f.texto })), fd);
      if ("erro" in r) throw new Error(r.erro);
      guardar(chave, [...novas, { de: "agente", texto: r.mensagem, proposta: r.proposta }]);
    } catch (e) {
      guardar(chave, falas); // a pergunta volta para o campo
      setTexto(pergunta);
      setAnexadas(anexadas);
      fotosEnviadas.set(chave, antes);
      setErro(e instanceof Error && e.message && !/fetch|server|digest/i.test(e.message) ? e.message : "O agente não respondeu. Confira a internet e tente de novo.");
    } finally {
      setEsperando(null);
    }
  };

  return (
    <div className="space-y-4">
      <div role="group" aria-label="Com quem conversar" className="flex flex-wrap gap-2">
        {AGENTES_CONVERSA.map((a) => (
          <Button key={a} type="button" size="sm" variant={a === agente ? "default" : "outline"} aria-pressed={a === agente} disabled={esperando !== null} onClick={() => { setAgente(a); setErro(""); setAnexadas([]); }}>
            {DADOS_AGENTE[a].nome}
          </Button>
        ))}
      </div>
      <div ref={lista} role="log" aria-label={`Conversa com ${DADOS_AGENTE[agente].nome}`} className="max-h-[28rem] space-y-3 overflow-y-auto rounded-xl bg-surface-low p-4 text-sm">
        {falas.length === 0 && <p className="text-muted-foreground">{DADOS_AGENTE[agente].papel} Pergunte o que quiser ou peça uma imagem, um vídeo ou um carrossel.</p>}
        {falas.map((f, i) => (
          <div key={i} className={cn("max-w-[85%] rounded-2xl px-4 py-2.5", f.de === "pessoa" ? "ml-auto bg-primary text-primary-foreground" : "bg-card ring-1 ring-border/80")}>
            {f.miniaturas && <Miniaturas urls={f.miniaturas} />}
            <p className="whitespace-pre-wrap break-words">{f.texto}</p>
            {f.proposta && <CartaoProposta p={f.proposta} fotos={i === falas.length - 1 ? fotosEnviadas.get(chave) : undefined} />}
          </div>
        ))}
        {esperando === agente && <p role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {DADOS_AGENTE[agente].nome} está escrevendo…</p>}
      </div>
      {falas.length === 0 && (
        <div className="flex flex-wrap gap-2">
          {SUGESTOES[agente].map((s) => <Button key={s} type="button" variant="outline" size="sm" className="h-auto whitespace-normal py-1.5 text-left" disabled={esperando !== null} onClick={() => void perguntar(s)}>{s}</Button>)}
        </div>
      )}
      {erro && <p role="alert" className="text-sm text-destructive">{erro}</p>}
      {anexadas.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Imagens para enviar">
          {anexadas.map((a, i) => (
            <li key={i} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={a.miniatura} alt={`Imagem ${i + 1}`} className="size-16 rounded-lg object-cover ring-1 ring-border/80" />
              <button type="button" aria-label={`Tirar a imagem ${i + 1}`} onClick={() => setAnexadas(anexadas.filter((_, j) => j !== i))} className="absolute -right-2 -top-2 rounded-full bg-foreground p-1 text-background"><X className="size-3" /></button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(ev) => { ev.preventDefault(); void perguntar(texto); }} className="flex items-end gap-2">
        <input ref={seletor} type="file" multiple accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(ev) => void anexar([...(ev.target.files ?? [])])} />
        <Button type="button" variant="outline" aria-label="Anexar imagens" title="Anexar imagens" disabled={esperando !== null || preparando || anexadas.length >= MAX_IMAGENS_CONVERSA} onClick={() => seletor.current?.click()}>{preparando ? <Loader2 className="animate-spin" /> : <ImagePlus />}</Button>
        <textarea
          onPaste={(ev) => { const f = [...ev.clipboardData.files].filter((x) => x.type.startsWith("image/")); if (f.length) { ev.preventDefault(); void anexar(f); } }}
          aria-label={`Mensagem para ${DADOS_AGENTE[agente].nome}`}
          rows={2}
          maxLength={2000}
          value={texto}
          onChange={(ev) => setTexto(ev.target.value)}
          onKeyDown={(ev) => { if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) { ev.preventDefault(); void perguntar(texto); } }}
          placeholder="Escreva a sua dúvida ou o que quer criar"
          className="min-h-11 w-full flex-1 resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-sm dark:bg-input/30"
        />
        <Button type="submit" disabled={(!texto.trim() && !anexadas.length) || esperando !== null || preparando}><SendHorizontal /> Enviar</Button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>A IA pode errar. As imagens vão para a IA: envie fotos de pessoas só com autorização por escrito, e nunca nomes ou dados de pacientes. A conversa fica salva só neste navegador.</span>
        {falas.length > 0 && <button type="button" className="underline" disabled={esperando !== null} onClick={() => { fotosEnviadas.delete(chave); guardar(chave, []); }}>Limpar conversa</button>}
      </div>
    </div>
  );
}
