"use client";

import { createContext, useContext, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Copy, Download, EllipsisVertical, Forward, Loader2, MailOpen, Pencil, Pin, PinOff, Reply, Search, Smile, Star, StarOff, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ResultadoConversa } from "@/modules/conversas/actions";
import { apagarMensagem, buscarDestinos, buscarNaConversa, encaminharMensagem, favoritarMensagem, fixarConversa, marcarNaoLida, reagirMensagem, type Achado, type Destino } from "@/modules/conversas/mensagens";
import { MAX_DESTINOS } from "@/modules/conversas/regras";

export type Foco = { tipo: "responder" | "editar"; id: string; autor: string; texto: string };
type Redacao = { texto: string; setTexto: (t: string) => void; foco: Foco | null; iniciar: (f: Foco) => void; encerrar: () => void };
const Contexto = createContext<Redacao | null>(null);
export const ID_CAMPO = "campo-mensagem";

/** O que está sendo escrito, respondido ou editado: compartilhado entre as mensagens e o campo de texto. */
export function RedacaoProvider({ children }: { children: React.ReactNode }) {
  const [texto, setTexto] = useState("");
  const [foco, setFoco] = useState<Foco | null>(null);
  const iniciar = (f: Foco) => {
    if (f.tipo === "editar") setTexto(f.texto);
    else if (foco?.tipo === "editar") setTexto("");
    setFoco(f);
    setTimeout(() => document.getElementById(ID_CAMPO)?.focus(), 150); // depois de o menu devolver o foco ao botão
  };
  const encerrar = () => {
    if (foco?.tipo === "editar") setTexto("");
    setFoco(null);
  };
  return <Contexto.Provider value={{ texto, setTexto, foco, iniciar, encerrar }}>{children}</Contexto.Provider>;
}
export function useRedacao(): Redacao {
  const r = useContext(Contexto);
  if (!r) throw new Error("useRedacao fora do RedacaoProvider");
  return r;
}

function irPara(id: string): boolean {
  const el = document.getElementById(`m-${id}`);
  if (!el) return false;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.add("ring-2", "ring-primary");
  setTimeout(() => el.classList.remove("ring-2", "ring-primary"), 1500);
  return true;
}

export function Citacao({ id, autor, texto }: { id: string; autor: string; texto: string }) {
  return (
    <button type="button" onClick={() => irPara(id) || toast("Essa mensagem é mais antiga que as mostradas aqui.")} className="mb-1.5 block w-full rounded-lg border-l-4 border-primary bg-foreground/5 px-2.5 py-1.5 text-left text-xs">
      <span className="block font-semibold">{autor}</span>
      <span className="line-clamp-2 break-words opacity-80">{texto}</span>
    </button>
  );
}

const REACOES = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
export type MensagemTela = {
  id: string;
  minha: boolean;
  autor: string;
  texto: string;
  temArquivo: boolean;
  noWhatsapp: boolean;
  favorita: boolean;
  editavel: boolean;
  apagavel: boolean;
  encaminhavel: boolean;
  reacaoCliente: string | null;
  reacaoEquipe: string | null;
};

/** Balão da mensagem com o menu de ações, como no WhatsApp Web. */
export function Balao({ m, children }: { m: MensagemTela; children: React.ReactNode }) {
  const [janela, setJanela] = useState<"apagar" | "encaminhar" | null>(null);
  const [ocupado, iniciar] = useTransition();
  const { iniciar: abrirRedacao } = useRedacao();

  const executar = (f: () => Promise<ResultadoConversa>, sucesso?: string) =>
    iniciar(async () => {
      try {
        const r = await f();
        if (!r.ok) toast.error(r.erro ?? "Não foi possível concluir.");
        else if (sucesso) toast.success(sucesso);
        if (r.ok) setJanela(null);
      } catch {
        toast.error("Sem resposta do sistema. Tente novamente.");
      }
    });
  const reagir = (e: string) => executar(() => reagirMensagem(m.id, e === m.reacaoEquipe ? "" : e));
  const reacoes = [m.reacaoCliente, m.reacaoEquipe].filter(Boolean);

  return (
    <div className={cn("group flex max-w-[85%] items-start gap-1", m.minha ? "flex-row-reverse self-end" : "self-start")}>
      <div className="min-w-0">
        <div id={`m-${m.id}`} className={cn("rounded-2xl px-3.5 py-2 text-sm transition-shadow", m.minha ? "bg-success-container text-on-success-container" : "bg-surface-container")}>{children}</div>
        {reacoes.length > 0 && (
          <p className={cn("-mt-1.5 flex px-2", m.minha && "justify-end")}>
            <span className="rounded-full bg-card px-1.5 py-0.5 text-sm leading-none ring-1 ring-border" aria-label={`Reações: ${reacoes.join(" ")}`}>{reacoes.join(" ")}</span>
          </p>
        )}
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" disabled={ocupado} aria-label="Ações da mensagem" className="shrink-0 opacity-50 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100" />}>
          {ocupado ? <Loader2 className="animate-spin" /> : <ChevronDown />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align={m.minha ? "end" : "start"} className="w-72">
          {m.noWhatsapp && (
            <>
              <div className="flex justify-between">
                {REACOES.map((e) => (
                  <DropdownMenuItem key={e} aria-label={`Reagir com ${e}`} onClick={() => reagir(e)} className={cn("justify-center px-2 py-1.5 text-lg", e === m.reacaoEquipe && "bg-accent")}>{e}</DropdownMenuItem>
                ))}
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => abrirRedacao({ tipo: "responder", id: m.id, autor: m.autor, texto: m.texto })}><Reply /> Responder</DropdownMenuItem>
            </>
          )}
          {m.encaminhavel && <DropdownMenuItem onClick={() => setJanela("encaminhar")}><Forward /> Encaminhar</DropdownMenuItem>}
          <DropdownMenuItem onClick={() => navigator.clipboard.writeText(m.texto).then(() => toast.success("Texto copiado."), () => toast.error("O navegador não permitiu copiar."))}><Copy /> Copiar texto</DropdownMenuItem>
          {m.temArquivo && <DropdownMenuItem render={<a href={`/api/midia/${m.id}`} download={`arquivo-${m.id.slice(0, 8)}`} />}><Download /> Baixar arquivo</DropdownMenuItem>}
          <DropdownMenuItem onClick={() => executar(() => favoritarMensagem(m.id, !m.favorita))}>{m.favorita ? <><StarOff /> Desfavoritar</> : <><Star /> Favoritar</>}</DropdownMenuItem>
          {m.editavel && <DropdownMenuItem onClick={() => abrirRedacao({ tipo: "editar", id: m.id, autor: m.autor, texto: m.texto })}><Pencil /> Editar</DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setJanela("apagar")}><Trash2 /> Apagar</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={janela === "apagar"} onOpenChange={(a) => !a && setJanela(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apagar mensagem?</DialogTitle>
            <DialogDescription>
              {m.apagavel ? "“Para todos” apaga também no celular do cliente. " : ""}“Só no sistema” tira a mensagem desta tela, mas ela continua no WhatsApp. Não dá para desfazer.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={ocupado} onClick={() => executar(() => apagarMensagem(m.id, false), "Mensagem apagada do sistema.")}>Só no sistema</Button>
            {m.apagavel && <Button type="button" variant="destructive" disabled={ocupado} onClick={() => executar(() => apagarMensagem(m.id, true), "Mensagem apagada para todos.")}>Para todos</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {janela === "encaminhar" && <Encaminhar ocupado={ocupado} fechar={() => setJanela(null)} enviar={(ids) => executar(() => encaminharMensagem(m.id, ids), "Mensagem encaminhada.")} />}
    </div>
  );
}

function Encaminhar({ ocupado, fechar, enviar }: { ocupado: boolean; fechar: () => void; enviar: (ids: string[]) => void }) {
  const [busca, setBusca] = useState("");
  const [lista, setLista] = useState<Destino[] | null>(null);
  const [escolhidos, setEscolhidos] = useState<Destino[]>([]);
  useEffect(() => {
    let vale = true;
    const t = setTimeout(() => {
      buscarDestinos(busca).then((d) => vale && setLista(d), () => vale && setLista([]));
    }, busca ? 300 : 0);
    return () => {
      vale = false;
      clearTimeout(t);
    };
  }, [busca]);
  const alternar = (d: Destino) => setEscolhidos((e) => (e.some((x) => x.id === d.id) ? e.filter((x) => x.id !== d.id) : [...e, d]));

  return (
    <Dialog open onOpenChange={(a) => !a && fechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Encaminhar para</DialogTitle>
          <DialogDescription>Até {MAX_DESTINOS} conversas. O assistente volta a responder quando o cliente escrever.</DialogDescription>
        </DialogHeader>
        <Input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar pelo nome" aria-label="Buscar conversa pelo nome" />
        <ul className="max-h-64 overflow-y-auto">
          {lista === null && <li className="p-3 text-center text-muted-foreground"><Loader2 className="mx-auto size-4 animate-spin" /></li>}
          {lista?.length === 0 && <li className="p-3 text-center text-muted-foreground">Nenhuma conversa encontrada.</li>}
          {lista?.map((d) => {
            const marcado = escolhidos.some((x) => x.id === d.id);
            return (
              <li key={d.id}>
                <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-surface-low">
                  <input type="checkbox" className="size-4 accent-primary" checked={marcado} disabled={!marcado && escolhidos.length >= MAX_DESTINOS} onChange={() => alternar(d)} />
                  <span className="truncate">{d.nome}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {escolhidos.length > 0 && <p className="text-xs text-muted-foreground">Vai para: <strong className="font-medium text-foreground">{escolhidos.map((d) => d.nome).join(", ")}</strong></p>}
        <DialogFooter>
          <Button type="button" disabled={ocupado || !escolhidos.length} onClick={() => enviar(escolhidos.map((d) => d.id))}>{ocupado ? <Loader2 className="animate-spin" /> : <Forward />} Encaminhar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Menu da conversa: buscar, favoritas, fixar e marcar como não lida. */
export function MenuConversa({ id, fixada, voltar }: { id: string; fixada: boolean; voltar: string }) {
  const [busca, setBusca] = useState<"texto" | "favoritas" | null>(null);
  const [ocupado, iniciar] = useTransition();
  const router = useRouter();
  const executar = (f: () => Promise<ResultadoConversa>, depois?: () => void) =>
    iniciar(async () => {
      const r = await f().catch((): ResultadoConversa => ({ ok: false, erro: "Sem resposta do sistema. Tente novamente." }));
      if (r.ok) depois?.();
      else toast.error(r.erro ?? "Não foi possível concluir.");
    });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" disabled={ocupado} aria-label="Mais opções da conversa" />}><EllipsisVertical /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem onClick={() => setBusca("texto")}><Search /> Buscar na conversa</DropdownMenuItem>
          <DropdownMenuItem onClick={() => setBusca("favoritas")}><Star /> Mensagens favoritas</DropdownMenuItem>
          <DropdownMenuItem onClick={() => executar(() => fixarConversa(id, !fixada))}>{fixada ? <><PinOff /> Desafixar</> : <><Pin /> Fixar no topo</>}</DropdownMenuItem>
          {/* sai da conversa: aberta, ela seria marcada como lida de novo */}
          <DropdownMenuItem onClick={() => executar(() => marcarNaoLida(id), () => router.push(voltar))}><MailOpen /> Marcar como não lida</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {busca && <Busca id={id} favoritas={busca === "favoritas"} fechar={() => setBusca(null)} />}
    </>
  );
}

function Busca({ id, favoritas, fechar }: { id: string; favoritas: boolean; fechar: () => void }) {
  const [termo, setTermo] = useState("");
  const [r, setR] = useState<{ achados: Achado[]; erro?: string } | null>(null);
  useEffect(() => {
    let vale = true;
    const t = setTimeout(() => {
      buscarNaConversa(id, termo, favoritas).then((x) => vale && setR(x), () => vale && setR({ achados: [], erro: "Não foi possível buscar." }));
    }, termo ? 350 : 0);
    return () => {
      vale = false;
      clearTimeout(t);
    };
  }, [id, termo, favoritas]);
  const abrir = (a: Achado) => {
    if (!document.getElementById(`m-${a.id}`)) return void toast("Essa mensagem é mais antiga que as mostradas na conversa.");
    fechar();
    setTimeout(() => irPara(a.id), 200); // depois de a janela fechar
  };
  return (
    <Dialog open onOpenChange={(a) => !a && fechar()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{favoritas ? "Mensagens favoritas" : "Buscar na conversa"}</DialogTitle>
          <DialogDescription className={favoritas ? "sr-only" : undefined}>Procura nas 1.000 mensagens mais recentes.</DialogDescription>
        </DialogHeader>
        <Input type="search" value={termo} onChange={(e) => setTermo(e.target.value)} placeholder="Palavra ou frase" aria-label="Palavra ou frase" />
        <ul className="max-h-80 space-y-1 overflow-y-auto">
          {r?.erro && <li role="alert" className="p-2 text-destructive">{r.erro}</li>}
          {r && !r.erro && r.achados.length === 0 && (favoritas || termo.trim()) && <li className="p-3 text-center text-muted-foreground">Nada encontrado.</li>}
          {r?.achados.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => abrir(a)} className="w-full rounded-lg px-2.5 py-2 text-left hover:bg-surface-low">
                <span className="line-clamp-3 break-words">{a.texto}</span>
                <span className="text-xs text-muted-foreground">{a.minha ? "Enviada" : "Recebida"} em {new Date(a.quando).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span>
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

const EMOJIS = "😊 😀 😂 🥰 😍 😉 😅 🤗 🤔 😢 😮 😴 👍 👏 🙏 👋 💪 🤝 ❤️ 💚 💙 ✨ 🎉 🌟 📅 ⏰ 📍 📞 💬 📎 📄 💳 ✅ ❌ ⚠️ 🏥 💉 🦷 💆 🌸".split(" ");

export function EscolherEmoji({ inserir, desativado }: { inserir: (e: string) => void; desativado: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline" size="icon-lg" disabled={desativado} aria-label="Inserir emoji" title="Inserir emoji" />}><Smile /></DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="grid w-72 grid-cols-8">
        {EMOJIS.map((e) => (
          <DropdownMenuItem key={e} closeOnClick={false} aria-label={`Inserir ${e}`} onClick={() => inserir(e)} className="justify-center py-1.5 text-lg">{e}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
