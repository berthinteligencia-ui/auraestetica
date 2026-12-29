"use client";

import { useActionState, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Copy, Loader2, Trash2, Upload } from "lucide-react";
import { AlertaForm, BotaoEnviar, Campo, CampoCheck, CampoTexto } from "@/components/forms/campos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { EstadoAcao } from "@/lib/acoes";
import { aprovarPost, confirmarEnvio, descartarPost, editarPost, fotosDasPaginas, prepararEnvio, publiqueiPost, refazerPost, salvarPaginas } from "@/modules/marketing/actions";
import { custo, MAX_TEXTO, MAX_TEXTO_PAGINA, MAX_TITULO_PAGINA, montarTexto, normalizarHashtags, type Formato, type Slide } from "@/modules/marketing/tipos";

type Salvo = { id: string; versao: number; legenda: string; hashtags: string[]; textoAlt: string; assinatura: string; agendado: boolean; sugestao: string; temMidia: boolean; paginas: Slide[]; temCapa: boolean; conectado: boolean; interno: boolean };

/** Texto e aprovação juntos: com mudança não salva, aprovar publicaria o texto antigo. */
export function EditarEAprovar(p: Salvo) {
  const [texto, setTexto] = useState(p.legenda);
  const [tags, setTags] = useState(p.hashtags.join(" "));
  const [alt, setAlt] = useState(p.textoAlt);
  const [paginas, setPaginas] = useState(p.paginas);
  const [ciente, setCiente] = useState(false);
  const semIdentificacao = !p.assinatura && ciente;
  const mudou = texto.trim() !== p.legenda.trim() || normalizarHashtags(tags).join(" ") !== p.hashtags.join(" ") || alt.trim() !== p.textoAlt.trim();
  const mudouPaginas = paginas.some((s, i) => s.titulo.trim() !== p.paginas[i]?.titulo || s.texto.trim() !== p.paginas[i]?.texto);
  const falta = mudou ? "Salve o texto antes de aprovar." : mudouPaginas ? "Salve as páginas antes de aprovar." : !p.temMidia ? (p.paginas.length ? "As páginas ainda não foram desenhadas. Salve as páginas de novo." : "Envie a foto ou o vídeo para poder aprovar.") : !p.legenda ? "Escreva a legenda para poder aprovar." : !p.assinatura && !ciente ? "Preencha a identificação ou marque “Aprovar mesmo assim”." : null;
  return (
    <>
      {paginas.length > 0 && <Card><CardHeader><CardTitle>Páginas do carrossel</CardTitle></CardHeader><CardContent><FormPaginas id={p.id} versao={p.versao} paginas={paginas} setPaginas={setPaginas} /></CardContent></Card>}
      {p.paginas.length > 1 && <Card><CardHeader><CardTitle>Fotos das páginas</CardTitle></CardHeader><CardContent><FormFotos id={p.id} versao={p.versao} paginas={p.paginas} temCapa={p.temCapa} falta={mudouPaginas ? "Salve as páginas antes de mexer nas fotos." : mudou ? "Salve o texto antes de mexer nas fotos." : null} /></CardContent></Card>}
      <Card><CardHeader><CardTitle>Texto</CardTitle></CardHeader><CardContent><FormTexto {...p} texto={texto} setTexto={setTexto} tags={tags} setTags={setTags} alt={alt} setAlt={setAlt} /></CardContent></Card>
      {!p.interno && <Card>
        <CardHeader><CardTitle>{!p.conectado ? "Publicar pelo aplicativo" : p.agendado ? "Mudar a data" : "Aprovar"}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {!p.assinatura && (
            <div className="space-y-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
              <p>Falta a identificação do profissional, obrigatória na publicidade em saúde. <Link href="/campanhas/equipe/configurar" className="font-medium underline underline-offset-2">Preencha em Configurar equipe</Link> ou marque a opção abaixo.</p>
              <label className="flex items-start gap-2.5 font-medium">
                <input type="checkbox" checked={ciente} onChange={(ev) => setCiente(ev.target.checked)} className="mt-0.5 size-4 rounded border-input" />
                <span>Aprovar mesmo assim. Sei que o post não está em conformidade e assumo a responsabilidade.</span>
              </label>
            </div>
          )}
          {p.conectado
            ? <FormAprovar id={p.id} versao={p.versao} sugestao={p.sugestao} falta={falta} ciente={semIdentificacao} />
            : <PublicarManual id={p.id} versao={p.versao} texto={montarTexto(p.legenda, p.assinatura, p.hashtags)} falta={falta} ciente={semIdentificacao} />}
        </CardContent>
      </Card>}
    </>
  );
}

function PublicarManual({ id, versao, texto, falta, ciente }: { id: string; versao: number; texto: string; falta: string | null; ciente: boolean }) {
  const [copiado, setCopiado] = useState(false);
  const [estado, enviar, enviando] = useActionState<EstadoAcao, FormData>(publiqueiPost.bind(null, id, versao), {});
  return (
    <div className="space-y-4 text-sm">
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>Baixe os arquivos, no botão embaixo da prévia, e copie o texto.</li>
        <li>Publique pelo aplicativo do Instagram. Se a mídia foi feita com IA, marque essa opção.</li>
        <li>Volte aqui e clique em “Já publiquei”.</li>
      </ol>
      <AlertaForm estado={estado} />
      <form action={enviar} className="flex flex-wrap gap-2">
        {ciente && <input type="hidden" name="ciente" value="on" />}
        <Button type="button" variant="outline" disabled={Boolean(falta)} onClick={() => navigator.clipboard?.writeText(texto).then(() => setCopiado(true), () => {})}>{copiado ? <Check /> : <Copy />} {copiado ? "Copiado" : "Copiar texto"}</Button>
        <Button type="submit" disabled={Boolean(falta) || enviando} onClick={(ev) => { if (!confirm("Confirma que este post já está no Instagram? Depois disso ele não pode mais ser alterado aqui.")) ev.preventDefault(); }}>Já publiquei</Button>
      </form>
      {falta && <p role="status" className="font-medium text-warning">{falta}</p>}
      <p className="text-xs text-muted-foreground">Para agendar e publicar sozinho, <Link href="/configuracoes/instagram" className="underline">conecte o Instagram</Link>.</p>
    </div>
  );
}

function FormPaginas({ id, versao, paginas, setPaginas }: { id: string; versao: number; paginas: Slide[]; setPaginas: (v: Slide[]) => void }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(salvarPaginas.bind(null, id, versao), {});
  const mudar = (i: number, v: Partial<Slide>) => setPaginas(paginas.map((s, j) => (j === i ? { ...s, ...v } : s)));
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      {paginas.map((s, i) => (
        <fieldset key={i} className="space-y-2">
          <legend className="text-xs font-medium text-muted-foreground">{i === 0 ? "Capa" : `Página ${i + 1}`}</legend>
          <Campo name={`titulo_${i}`} label="Título" maxLength={MAX_TITULO_PAGINA} value={s.titulo} onChange={(ev) => mudar(i, { titulo: ev.target.value })} required />
          <CampoTexto name={`texto_${i}`} label="Texto" rows={2} maxLength={MAX_TEXTO_PAGINA} value={s.texto} onChange={(ev) => mudar(i, { texto: ev.target.value })} />
        </fieldset>
      ))}
      <BotaoEnviar variante="secondary">Salvar páginas</BotaoEnviar>
      <p className="text-xs text-muted-foreground">As páginas são redesenhadas em alguns segundos, sem custo de imagem.</p>
    </form>
  );
}

function FormFotos({ id, versao, paginas, temCapa, falta }: { id: string; versao: number; paginas: Slide[]; temCapa: boolean; falta: string | null }) {
  const [estado, enviar, enviando] = useActionState<EstadoAcao, FormData>(fotosDasPaginas.bind(null, id, versao), {});
  const [ideia, setIdeia] = useState("");
  const temFoto = (i: number) => (i === 0 ? temCapa : Boolean(paginas[i].foto));
  const [marcadas, setMarcadas] = useState(() => paginas.flatMap((_, i) => (i > 0 && !temFoto(i) ? [i] : [])));
  const n = marcadas.length;
  const falhas = paginas.flatMap((s, i) => (s.falha_foto ? [`${i === 0 ? "Capa" : `Página ${i + 1}`}: ${s.falha_foto}`] : []));
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      {falhas.length > 0 && <div role="status" className="text-sm text-warning"><p className="font-medium">Estas fotos não saíram:</p><ul className="list-disc pl-5">{falhas.map((f) => <li key={f}>{f}</li>)}</ul></div>}
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm text-muted-foreground">Marque as páginas. O texto delas não muda.</legend>
        {paginas.map((s, i) => (
          <label key={i} className="flex items-start gap-2.5 text-sm">
            <input type="checkbox" name="pagina" value={i} checked={marcadas.includes(i)} onChange={(ev) => setMarcadas(ev.target.checked ? [...marcadas, i] : marcadas.filter((x) => x !== i))} className="mt-0.5 size-4 rounded border-input" />
            <span>{i === 0 ? "Capa" : `Página ${i + 1}`}: {s.titulo} <span className="text-xs text-muted-foreground">({temFoto(i) ? "já tem foto" : "sem foto"})</span></span>
          </label>
        ))}
      </fieldset>
      <CampoTexto name="instrucao" label="Como devem ser as fotos (opcional)" rows={2} maxLength={1500} placeholder="Ex.: ambiente claro da clínica, tons de verde, sem pessoas" value={ideia} onChange={(ev) => setIdeia(ev.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="acao" value="criar" disabled={!n || Boolean(falta) || enviando}>{n > 1 ? `Criar ${n} fotos com IA` : "Criar foto com IA"}</Button>
        {marcadas.some(temFoto) && <Button type="submit" name="acao" value="tirar" variant="outline" disabled={Boolean(falta) || enviando} onClick={(ev) => { if (!confirm("Tirar a foto das páginas marcadas? Ela será apagada.")) ev.preventDefault(); }}>Tirar as fotos</Button>}
      </div>
      <p role="status" className={falta ? "text-sm font-medium text-warning" : "text-xs text-muted-foreground"}>{falta ?? (n ? `Custa cerca de ${custo("carrossel", n)} na sua conta do Gemini. Página que já tem foto recebe uma nova no lugar.` : "Marque pelo menos uma página.")}</p>
    </form>
  );
}

type Campos = { texto: string; setTexto: (v: string) => void; tags: string; setTags: (v: string) => void; alt: string; setAlt: (v: string) => void };

function FormTexto({ id, assinatura, agendado, texto, setTexto, tags, setTags, alt, setAlt }: Salvo & Campos) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(editarPost.bind(null, id), {});
  const final = montarTexto(texto, assinatura, normalizarHashtags(tags));
  const total = [...final].length;
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      <CampoTexto name="legenda" label="Legenda" rows={12} value={texto} onChange={(ev) => setTexto(ev.target.value)} erro={estado.erros?.legenda} />
      <Campo name="hashtags" label="Hashtags" value={tags} onChange={(ev) => setTags(ev.target.value)} />
      <Campo name="texto_alt" label="Descrição da imagem para quem não enxerga" maxLength={1000} value={alt} onChange={(ev) => setAlt(ev.target.value)} erro={estado.erros?.texto_alt} />
      <div className="rounded-lg bg-muted/50 p-3 text-sm">
        <p className="mb-1 text-xs font-medium text-muted-foreground">Como vai aparecer <span className={total > MAX_TEXTO ? "text-destructive" : ""}>({total} de {MAX_TEXTO} letras)</span></p>
        <p className="whitespace-pre-wrap break-words">{final}</p>
      </div>
      {agendado && <p className="text-xs text-warning">Este post já está aprovado. Se você salvar uma mudança, ele precisa ser aprovado de novo.</p>}
      <BotaoEnviar variante="secondary">Salvar texto</BotaoEnviar>
    </form>
  );
}

function FormAprovar({ id, versao, sugestao, falta, ciente }: { id: string; versao: number; sugestao: string; falta: string | null; ciente: boolean }) {
  const [estado, enviar, enviando] = useActionState<EstadoAcao, FormData>(aprovarPost.bind(null, id, versao), {});
  return (
    <form action={enviar} className="space-y-4">
      <AlertaForm estado={estado} />
      {ciente && <input type="hidden" name="ciente" value="on" />}
      <Campo name="publicar_em" label="Publicar em" type="datetime-local" defaultValue={sugestao} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="quando" value="data" disabled={Boolean(falta) || enviando}>Aprovar e agendar</Button>
        <Button type="submit" name="quando" value="agora" variant="outline" disabled={Boolean(falta) || enviando} onClick={(ev) => { if (!confirm("Publicar agora no Instagram? Depois de publicado, só dá para apagar pelo aplicativo.")) ev.preventDefault(); }}>Aprovar e publicar agora</Button>
      </div>
      <p role="status" className={falta ? "text-sm font-medium text-warning" : "text-xs text-muted-foreground"}>{falta ?? "O sistema precisa estar ligado na hora marcada."}</p>
    </form>
  );
}

export function FormRefazer({ id, formato }: { id: string; formato: Formato }) {
  const [estado, enviar] = useActionState<EstadoAcao, FormData>(refazerPost.bind(null, id), {});
  return (
    <form action={enviar} className="space-y-4" onSubmit={(ev) => { if (formato === "carrossel" && /foto|image|imagem|figura|ilustra/i.test(String(new FormData(ev.currentTarget).get("instrucao"))) && !confirm("Este pedido muda só o texto. Para criar ou trocar fotos, use o cartão “Fotos das páginas”. Quer pedir a mudança de texto mesmo assim?")) ev.preventDefault(); }}>
      <AlertaForm estado={estado} />
      <CampoTexto name="instrucao" label="O que mudar" rows={3} maxLength={1500} placeholder="Ex.: mais curto e com um exemplo do dia a dia" />
      {formato === "carrossel"
        ? <p className="text-xs text-muted-foreground">Muda o texto das páginas e a legenda. Para as fotos, use o cartão “Fotos das páginas”.</p>
        : <CampoCheck name="nova_midia" label={formato === "reel" ? "Criar outro vídeo com IA" : "Criar outra imagem com IA"} dica={`Substitui o arquivo atual. Custa cerca de ${custo(formato)} na sua conta do Gemini.`} />}
      <BotaoEnviar variante="secondary">Pedir para refazer</BotaoEnviar>
    </form>
  );
}

export function EnviarArquivo({ id, formato }: { id: string; formato: Formato }) {
  const router = useRouter();
  const campo = useRef<HTMLInputElement>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const enviar = async (arquivo: File) => {
    setErro("");
    setEnviando(true);
    try {
      const p = await prepararEnvio(id, arquivo.size);
      if ("erro" in p) return setErro(p.erro);
      const r = await fetch(p.url, { method: "PUT", headers: { "Content-Type": arquivo.type || "application/octet-stream" }, body: arquivo });
      if (!r.ok) return setErro("O arquivo não chegou ao armazenamento. Tente de novo.");
      const c = await confirmarEnvio(id, p.caminho);
      if (c.erro) return setErro(c.erro);
      router.refresh();
    } catch {
      setErro("Não foi possível enviar. Confira a internet e tente de novo.");
    } finally {
      setEnviando(false);
      if (campo.current) campo.current.value = "";
    }
  };
  return (
    <div className="space-y-2">
      <input ref={campo} type="file" className="sr-only" tabIndex={-1} aria-hidden="true" accept={formato === "reel" ? "video/mp4,video/quicktime" : "image/jpeg,image/png,image/webp"} onChange={(ev) => { const f = ev.target.files?.[0]; if (f) void enviar(f); }} />
      <Button type="button" variant="outline" className="w-full" disabled={enviando} onClick={() => campo.current?.click()}>
        {enviando ? <Loader2 className="animate-spin" /> : <Upload />} {enviando ? "Enviando…" : formato === "reel" ? "Usar o meu vídeo" : formato === "carrossel" ? "Usar a minha foto na capa" : "Usar a minha foto"}
      </Button>
      <p className="text-xs text-muted-foreground">{formato === "reel" ? "MP4 ou MOV em pé (9:16), de 3 segundos ou mais, até 50 MB." : "JPG, PNG ou WebP até 20 MB. De preferência em pé (4:5)."} Só use imagem de paciente com autorização por escrito.</p>
      {erro && <p role="alert" className="text-sm text-destructive">{erro}</p>}
    </div>
  );
}

export function BotaoDescartar({ id }: { id: string }) {
  return (
    <form action={descartarPost.bind(null, id)} onSubmit={(ev) => { if (!confirm("Descartar este post? A imagem ou o vídeo será apagado.")) ev.preventDefault(); }}>
      <BotaoEnviar variante="outline"><Trash2 /> Descartar</BotaoEnviar>
    </form>
  );
}
