import Link from "next/link";
import { ChartLine, CircleCheck, CircleDashed, Clapperboard, PenLine, Send, ShieldCheck, Target, type LucideIcon } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { criarClienteServidor } from "@/lib/supabase/server";
import { chavesSalvas, iaDaClinica } from "@/modules/agente/dados";
import { enderecosDeLeitura } from "@/modules/marketing/armazenamento";
import { AGENTES, arquivosParaBaixar, CONFIG_PADRAO, DADOS_AGENTE, ehInterno, EM_PRODUCAO, ROTULO_FORMATO, type Agente, type Post, type Slide } from "@/modules/marketing/tipos";
import { Conversa } from "./conversa";
import { FormPlano, FormPost } from "./form-pedidos";
import { Atualizar, Baixar, Midia, SeloStatus } from "./partes";

export const metadata = { title: "Equipe de marketing" };

const ICONE: Record<Agente, LucideIcon> = { estrategista: Target, redator: PenLine, diretor: Clapperboard, revisor: ShieldCheck, publicador: Send, analista: ChartLine };
type Resumo = Pick<Post, "id" | "status" | "formato" | "tema" | "legenda" | "texto_alt" | "midia_caminho" | "midia_mime" | "publicar_em" | "publicado_em" | "aprovado_em" | "erro" | "parecer" | "objetivo">;
type Atividade = { id: number; agente: Agente; texto: string; ok: boolean; created_at: string; post_id: string | null };

export default async function EquipePage({ searchParams }: { searchParams: Promise<{ descartado?: string }> }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const admin = PODE_ADMINISTRAR.includes(perfil.papel);
  const sp = await searchParams;
  const db = await criarClienteServidor();
  const [cfg, posts, atividades, pedidos, ig, ia, { chaves }, carrossel] = await Promise.all([
    db.from("marketing_config").select("posts_semana, automatico, gerar_midia").maybeSingle(),
    db.from("marketing_posts").select("id, status, formato, tema, legenda, texto_alt, midia_caminho, midia_mime, publicar_em, publicado_em, aprovado_em, erro, parecer, objetivo").neq("status", "descartado").order("created_at", { ascending: false }).limit(60),
    db.from("marketing_atividades").select("id, agente, texto, ok, created_at, post_id").order("created_at", { ascending: false }).limit(40),
    db.from("marketing_pedidos").select("tipo, status, erro").order("created_at", { ascending: false }).limit(5),
    criarClienteAdmin().from("marketing_instagram").select("usuario, erro").eq("clinica_id", perfil.clinicaId).maybeSingle(),
    iaDaClinica(perfil.clinicaId).catch(() => null),
    chavesSalvas(perfil.clinicaId),
    db.from("marketing_posts").select("id, slides").eq("formato", "carrossel").neq("status", "descartado").order("created_at", { ascending: false }).limit(60), // coluna da 0031
  ]);

  const desatualizado = (
    <p role="alert" className="mb-6 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm">Falta uma atualização do banco de dados para {cfg.error ? "a equipe trabalhar" : "criar carrosséis e pedir posts antes de configurar a equipe"}. No Supabase, abra o SQL Editor, cole o conteúdo do arquivo <strong>supabase/atualizar-0030-e-0031.sql</strong> e rode.</p>
  );
  if (cfg.error)
    return (
      <>
        <CabecalhoPagina titulo="Equipe de marketing" />
        {desatualizado}
      </>
    );

  const lista = (posts.data ?? []) as Resumo[];
  const feed = (atividades.data ?? []) as Atividade[];
  const fila = pedidos.data ?? [];
  const trabalhando = new Set<Agente>();
  for (const p of lista) {
    if (p.status === "redacao") trabalhando.add("redator");
    if (p.status === "midia") trabalhando.add("diretor");
    if (p.status === "revisao") trabalhando.add("revisor");
    if (p.status === "publicando") trabalhando.add("publicador");
  }
  for (const p of fila) if (p.status === "pendente") trabalhando.add(p.tipo === "plano" ? "estrategista" : "analista");

  const urls = await enderecosDeLeitura(lista.flatMap((p) => (p.midia_caminho ? [p.midia_caminho] : []))).catch(() => ({}) as Record<string, string>);
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });
  const paginasDe = new Map(((carrossel.data ?? []) as { id: string; slides: Slide[] }[]).map((x) => [x.id, x.slides]));
  const conectado = Boolean(ig.data && !ig.data.erro);
  const passos = [
    { ok: Boolean(ia), texto: "Cadastrar a IA que conversa e escreve (a mesma do assistente do WhatsApp)", href: "/configuracoes/agente" },
    { ok: Boolean(chaves.gemini) || cfg.data?.gerar_midia === false, texto: "Cadastrar a chave do Gemini, que cria fotos e vídeos (sem ela, dá para fazer carrossel com texto e usar as suas fotos)", href: "/campanhas/equipe/configurar#gemini" },
    { ok: Boolean(cfg.data), texto: "Contar quem é o público e quem assina os posts (a identificação é exigida na aprovação)", href: "/campanhas/equipe/configurar" },
    { ok: conectado, texto: ig.data?.erro ? "Conectar o Instagram de novo: o acesso venceu" : "Conectar o Instagram, para publicar sozinho (opcional: sem ele, você baixa e publica pelo aplicativo)", href: "/configuracoes/instagram" },
  ];
  const grupos = [
    { titulo: "Esperando a sua decisão", itens: lista.filter((p) => (p.status === "aprovacao" && !ehInterno(p)) || p.status === "falhou") },
    { titulo: "Em produção", itens: lista.filter((p) => EM_PRODUCAO.includes(p.status)) },
    { titulo: "Agendados", itens: lista.filter((p) => p.status === "agendado") },
    { titulo: "Acervo interno (não publicado)", itens: lista.filter((p) => p.status === "aprovacao" && ehInterno(p)) },
    { titulo: "Publicados", itens: lista.filter((p) => p.status === "publicado").slice(0, 12) },
  ].filter((g) => g.itens.length);
  const falhaPlano = fila.find((p) => p.tipo === "plano");

  return (
    <>
      <Atualizar ativo={trabalhando.size > 0} />
      <CabecalhoPagina titulo="Equipe de marketing" descricao={`Agentes de IA que planejam, criam, publicam e analisam os posts do Instagram${ig.data ? ` @${ig.data.usuario}` : ""}. Nada é publicado sem a aprovação de um administrador.`} />
      {admin && carrossel.error && desatualizado}
      <AvisoSalvo mostrar={sp.descartado === "1"} texto="Post descartado." />
      {falhaPlano?.status === "falhou" && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">O último planejamento falhou: {falhaPlano.erro}</p>}

      {admin && passos.some((p) => !p.ok) && (
        <Card className="mb-6">
          <CardHeader><CardTitle>Para a equipe ficar completa</CardTitle></CardHeader>
          <CardContent>
            <ol className="space-y-2 text-sm">
              {passos.map((p) => (
                <li key={p.texto} className="flex items-start gap-2">
                  {p.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-label="Feito" /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Falta" />}
                  {p.ok ? <span className="text-muted-foreground">{p.texto}</span> : <Link href={p.href} className="font-medium underline underline-offset-2">{p.texto}</Link>}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      )}

      {admin && (
        <Card className="mb-6">
          <CardHeader><CardTitle>Converse com a equipe</CardTitle></CardHeader>
          <CardContent>{ia ? <Conversa clinicaId={perfil.clinicaId} /> : <p className="text-sm">Para conversar com os agentes, <Link href="/configuracoes/agente" className="font-medium underline underline-offset-2">cadastre a chave da IA</Link>.</p>}</CardContent>
        </Card>
      )}

      <ul className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {AGENTES.map((a) => {
          const Icone = ICONE[a];
          const ultima = feed.find((x) => x.agente === a);
          return (
            <li key={a} className="flex gap-3 rounded-2xl bg-card p-4 ring-1 ring-border/80">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-low text-primary"><Icone className="size-5" aria-hidden="true" /></span>
              <div className="min-w-0 text-sm">
                <p className="font-semibold">{DADOS_AGENTE[a].nome}{trabalhando.has(a) && <span className="ml-2 text-xs font-medium text-success">trabalhando…</span>}</p>
                <p className="text-muted-foreground">{DADOS_AGENTE[a].papel}</p>
                {a === "publicador" && !conectado && <p className="mt-1 text-xs text-muted-foreground">Esperando o Instagram. Enquanto isso, baixe o post pronto e publique pelo aplicativo.</p>}
                {ultima && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground" title={ultima.texto}>{fmt.format(new Date(ultima.created_at))} · {ultima.texto}</p>}
              </div>
            </li>
          );
        })}
      </ul>

      {admin && (
        <div className="mb-8 grid gap-4 lg:grid-cols-2">
          <Card><CardHeader><CardTitle>Planejar a semana</CardTitle></CardHeader><CardContent><FormPlano quantidade={(cfg.data ?? CONFIG_PADRAO).posts_semana} /></CardContent></Card>
          <Card><CardHeader><CardTitle>Pedir um post específico</CardTitle></CardHeader><CardContent><FormPost /></CardContent></Card>
        </div>
      )}

      {grupos.length === 0 && <EstadoVazio texto="Nenhum post ainda. Peça uma semana de posts ou converse com a equipe." />}
      {grupos.map((g) => (
        <section key={g.titulo} className="mb-8">
          <h2 className="mb-3 font-heading text-lg font-semibold">{g.titulo} <span className="text-sm font-normal text-muted-foreground">({g.itens.length})</span></h2>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {g.itens.map((p) => {
              const quando = p.publicado_em ?? p.publicar_em;
              return (
                <li key={p.id} className="flex flex-col overflow-hidden rounded-2xl bg-card ring-1 ring-border/80">
                  <Midia url={p.midia_caminho ? urls[p.midia_caminho] : undefined} mime={p.midia_mime} alt={p.texto_alt || p.tema} className="aspect-[4/5] w-full" />
                  <Link href={`/campanhas/equipe/${p.id}`} className="flex flex-1 flex-col gap-2 p-4 text-sm hover:bg-surface-low">
                    <span className="flex flex-wrap items-center gap-2"><SeloStatus status={p.status} interno={ehInterno(p)} /><span className="text-xs text-muted-foreground">{ROTULO_FORMATO[p.formato]}</span></span>
                    <span className="font-semibold">{p.tema}</span>
                    {p.erro ? <span className="line-clamp-3 text-xs text-destructive">{p.erro}</span> : p.parecer?.problemas.length ? <span className="line-clamp-2 text-xs text-warning">Revisor: {p.parecer.problemas[0]}</span> : null}
                    {quando && <span className="mt-auto text-xs text-muted-foreground">{p.publicado_em ? "Publicado em" : p.aprovado_em ? "Publica em" : "Sugestão:"} {fmt.format(new Date(quando))}</span>}
                  </Link>
                  {p.midia_caminho && !EM_PRODUCAO.includes(p.status) && <div className="px-4 pb-4"><Baixar id={p.id} total={arquivosParaBaixar({ ...p, slides: paginasDe.get(p.id) }).length} video={p.formato === "reel"} /></div>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {feed.length > 0 && (
        <details className="rounded-2xl bg-card p-5 text-sm ring-1 ring-border/80">
          <summary className="cursor-pointer font-medium">O que a equipe fez</summary>
          <ul className="mt-4 space-y-2">
            {feed.map((x) => (
              <li key={x.id} className={x.ok ? "" : "text-warning"}>
                <span className="font-mono text-xs text-muted-foreground">{fmt.format(new Date(x.created_at))}</span> <strong>{DADOS_AGENTE[x.agente].nome}:</strong> {x.texto}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
