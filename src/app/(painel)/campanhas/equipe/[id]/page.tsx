import Link from "next/link";
import { notFound } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { z } from "zod";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { partesLocais } from "@/modules/agenda/tempo";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { enderecosDeLeitura } from "@/modules/marketing/armazenamento";
import { arquivosParaBaixar, ehInterno, EDITAVEL, EM_PRODUCAO, montarTexto, ROTULO_FORMATO, type Post } from "@/modules/marketing/tipos";
import { Atualizar, Baixar, Midia, SeloStatus } from "../partes";
import { BotaoDescartar, EditarEAprovar, EnviarArquivo, FormRefazer } from "./form-post";

export const metadata = { title: "Post do Instagram" };

export default async function PostPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ aprovado?: string; erro?: string }> }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const { id } = await params;
  const sp = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await criarClienteServidor();
  const [{ data }, { data: cfg }] = await Promise.all([db.from("marketing_posts").select("*").eq("id", id).maybeSingle(), db.from("marketing_config").select("assinatura").maybeSingle()]);
  const p = data as Post | null;
  if (!p) notFound();

  const { data: ig } = await criarClienteAdmin().from("marketing_instagram").select("erro").eq("clinica_id", perfil.clinicaId).maybeSingle();
  const paginas = p.slides ?? [];
  const arquivos = arquivosParaBaixar(p);
  const urls = await enderecosDeLeitura(arquivos).catch(() => ({}) as Record<string, string>);
  const url = p.midia_caminho ? urls[p.midia_caminho] : undefined;
  const editavel = PODE_ADMINISTRAR.includes(perfil.papel) && EDITAVEL.includes(p.status);
  const produzindo = EM_PRODUCAO.includes(p.status);
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeStyle: "short", timeZone: perfil.fusoHorario });
  // sugestão no passado vira "daqui a uma hora"
  const agora = new Date();
  const sugerida = p.publicar_em && new Date(p.publicar_em) > agora ? new Date(p.publicar_em) : new Date(agora.getTime() + 3_600_000);
  const local = partesLocais(sugerida, perfil.fusoHorario);

  return (
    <>
      <Atualizar ativo={produzindo} />
      <CabecalhoPagina
        titulo={p.tema}
        descricao={`${ROTULO_FORMATO[p.formato]}${p.midia_ia ? " · mídia criada com IA (o Instagram mostra esse aviso)" : ""}`}
        acoes={
          <>
            <SeloStatus status={p.status} interno={ehInterno(p)} />
            {p.permalink && <a href={p.permalink} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline" })}><ExternalLink /> Ver no Instagram</a>}
            {editavel && <BotaoDescartar id={p.id} />}
          </>
        }
      />
      <AvisoSalvo mostrar={sp.aprovado === "1" && p.status !== "falhou"} texto="Post aprovado. O publicador cuida do resto." />
      {(sp.erro || p.erro) && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{sp.erro || p.erro}</p>}
      {p.status === "agendado" && p.publicar_em && <p className="mb-4 text-sm">Vai ser publicado em <strong>{fmt.format(new Date(p.publicar_em))}</strong>.</p>}
      {p.publicado_em && <p className="mb-4 text-sm">Publicado em <strong>{fmt.format(new Date(p.publicado_em))}</strong>.</p>}
      {p.aprovado_em && p.sem_identificacao && <p className="mb-4 text-sm text-warning">Aprovado sem a identificação do profissional, com ciência de quem aprovou.</p>}
      {ehInterno(p) && <p className="mb-4 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm">Material do acervo interno da clínica: não será publicado. Você pode editar e baixar os arquivos.</p>}
      {produzindo && <p role="status" className="mb-4 text-sm text-muted-foreground">A equipe está trabalhando neste post. A página se atualiza sozinha.</p>}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,22rem)_1fr]">
        <div className="space-y-4">
          <Midia url={url} mime={p.midia_mime} alt={p.texto_alt || p.tema} className={`w-full rounded-2xl ${p.formato === "reel" ? "aspect-[9/16]" : "aspect-[4/5]"}`} />
          {p.formato === "carrossel" && arquivos.length > 1 && (
            <ul className="grid grid-cols-3 gap-2" aria-label="Demais páginas">
              {arquivos.slice(1).map((c, i) => <li key={c}><a href={urls[c]} target="_blank" rel="noreferrer"><Midia url={urls[c]} mime="image/jpeg" alt={`Página ${i + 2}`} className="aspect-[4/5] w-full rounded-lg ring-1 ring-border/80" /></a></li>)}
            </ul>
          )}
          {!produzindo && <Baixar id={p.id} total={arquivos.length} video={p.formato === "reel"} avulsas />}
          {editavel && <EnviarArquivo id={p.id} formato={p.formato} />}
        </div>
        <div className="space-y-4">
          {p.parecer && (
            <Card>
              <CardHeader><CardTitle>Parecer do revisor</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                {p.parecer.problemas.length ? <ul className="list-disc space-y-1 pl-5 text-warning">{p.parecer.problemas.map((x) => <li key={x}>{x}</li>)}</ul> : <p>Nenhum problema encontrado.</p>}
                {p.midia_caminho && !p.parecer.viuMidia && <p className="text-warning">O revisor não conseguiu ver {p.formato === "reel" ? "o vídeo" : "a imagem"}. Assista ou olhe com atenção antes de aprovar.</p>}
                <p className="text-xs text-muted-foreground">O revisor é uma IA e pode errar. Quem aprova responde pelo conteúdo perante o conselho profissional.</p>
              </CardContent>
            </Card>
          )}
          {editavel ? (
            <>
              <EditarEAprovar interno={ehInterno(p)} paginas={paginas} temCapa={Boolean(p.foto_capa)} conectado={Boolean(ig && !ig.erro)} id={p.id} versao={p.versao} legenda={p.legenda} hashtags={p.hashtags} textoAlt={p.texto_alt} assinatura={cfg?.assinatura ?? ""} agendado={p.status === "agendado"} sugestao={`${local.data}T${local.hhmm}`} temMidia={Boolean(p.midia_caminho)} />
              <Card><CardHeader><CardTitle>Pedir mudança para a equipe</CardTitle></CardHeader><CardContent><FormRefazer id={p.id} formato={p.formato} /></CardContent></Card>
            </>
          ) : (
            <Card><CardHeader><CardTitle>Texto</CardTitle></CardHeader><CardContent><p className="whitespace-pre-wrap break-words text-sm">{p.texto_final ?? (p.legenda ? montarTexto(p.legenda, cfg?.assinatura ?? "", p.hashtags) : "O redator ainda está escrevendo.")}</p></CardContent></Card>
          )}
        </div>
      </div>
      <p className="mt-6"><Link href="/campanhas/equipe" className="text-sm text-muted-foreground hover:underline">← Voltar para a equipe</Link></p>
    </>
  );
}
