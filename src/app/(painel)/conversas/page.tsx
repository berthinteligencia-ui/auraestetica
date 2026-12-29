import Link from "next/link";
import { ArrowLeft, Ban, Bot, CalendarPlus, Check, CheckCheck, CircleAlert, Forward, Pin, Star } from "lucide-react";
import { z } from "zod";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { buttonVariants } from "@/components/ui/button";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { decifrar } from "@/lib/crypto/aesgcm";
import { formatarTelefone } from "@/lib/formatos/telefone";
import { criarClienteServidor } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { ROTULO_STATUS_AG, type StatusAgendamento } from "@/modules/agenda/schema";
import { hojeLocal, partesLocais } from "@/modules/agenda/tempo";
import { estaNoWhatsapp, podeApagarParaTodos, podeEditar, podeEncaminhar, type MensagemRegra } from "@/modules/conversas/regras";
import { situacao } from "@/modules/whatsapp/conexao";
import { Balao, Citacao, MenuConversa, RedacaoProvider } from "./mensagens";
import { AcoesConversa, AtualizarSozinho, EtapaCliente, MarcarLida, Midia, Responder, Rolagem, TagsCliente } from "./partes";

export const metadata = { title: "Conversas" };

const FILTROS = [
  ["abertas", "Abertas"],
  ["equipe", "Com a equipe"],
  ["encerradas", "Encerradas"],
] as const;
type Filtro = (typeof FILTROS)[number][0];

type Conversa = {
  id: string;
  modo: "bot" | "humano";
  status: "aberta" | "encerrada";
  nao_lidas: number;
  motivo_transbordo: string | null;
  ultima_mensagem_em: string;
  fixada_em?: string | null;
  clientes: { id: string; nome: string; telefone_e164: string; etapa_funil_id: string | null };
  usuarios: { nome: string } | null;
};
type Mensagem = MensagemRegra & {
  id: string;
  texto_cifrado: string;
  erro: string | null;
  resposta_a?: string | null;
  encaminhada?: boolean;
  editada_em?: string | null;
  favorita?: boolean;
  reacao_cliente?: string | null;
  reacao_equipe?: string | null;
  entrega?: number;
};

const COLUNAS = "id, modo, status, nao_lidas, motivo_transbordo, ultima_mensagem_em, clientes!inner(id, nome, telefone_e164, etapa_funil_id), usuarios(nome)";
const LIMITE_MENSAGENS = 100;

function ler(texto: string) {
  try {
    return decifrar(texto);
  } catch {
    return "[não foi possível abrir esta mensagem]";
  }
}

export default async function ConversasPage({ searchParams }: { searchParams: Promise<{ c?: string; f?: string; q?: string }> }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const sp = await searchParams;
  const filtro: Filtro = FILTROS.find(([f]) => f === sp.f)?.[0] ?? "abertas";
  const idAberta = z.uuid().safeParse(sp.c).success ? sp.c! : null;
  const busca = (sp.q ?? "").trim().slice(0, 60);
  const comBusca = busca ? `&q=${encodeURIComponent(busca)}` : "";
  const supabase = await criarClienteServidor();

  const listar = (completo: boolean) => {
    let lista = supabase.from("conversas").select(completo ? `${COLUNAS}, fixada_em` : COLUNAS).eq("status", filtro === "encerradas" ? "encerrada" : "aberta");
    if (completo) lista = lista.order("fixada_em", { ascending: false, nullsFirst: false });
    if (filtro === "equipe") lista = lista.not("motivo_transbordo", "is", null);
    if (busca) lista = lista.ilike("clientes.nome", `%${busca.replace(/[\\%_]/g, "\\$&")}%`);
    return lista.order("ultima_mensagem_em", { ascending: false }).limit(100);
  };
  const [completa, { data: aberta }] = await Promise.all([listar(true), idAberta ? supabase.from("conversas").select(COLUNAS).eq("id", idAberta).maybeSingle() : Promise.resolve({ data: null })]);
  const semAcoes = completa.error?.code === "42703"; // banco ainda sem a migration 0024
  const { data: brutas, error } = semAcoes ? await listar(false) : completa;
  const conversas = (brutas ?? []) as unknown as Conversa[];
  const atual = aberta as unknown as Conversa | null;

  const hoje = hojeLocal(perfil.fusoHorario);
  const quando = (iso: string) => {
    const p = partesLocais(iso, perfil.fusoHorario);
    return p.data === hoje ? p.hhmm : `${p.data.slice(8)}/${p.data.slice(5, 7)}`;
  };
  const conectado = (await situacao(perfil.clinicaId)).status === "conectado";

  return (
    <>
      <AtualizarSozinho />
      <CabecalhoPagina
        titulo="Conversas"
        descricao="Atendimento pelo WhatsApp, com o assistente e a equipe na mesma tela."
        acoes={
          <nav aria-label="Filtrar conversas" className="flex rounded-full bg-surface-low p-1">
            {FILTROS.map(([f, rotulo]) => (
              <Link key={f} href={`/conversas?f=${f}`} aria-current={f === filtro ? "page" : undefined} className={cn("rounded-full px-3 py-1.5 text-sm font-medium", f === filtro ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                {rotulo}
              </Link>
            ))}
          </nav>
        }
      />
      {!conectado && (
        <p role="status" className="mb-4 rounded-xl bg-warning-container px-3 py-2 text-sm text-on-warning-container">
          O WhatsApp está desconectado: mensagens não chegam nem saem.{" "}
          {perfil.papel === "admin" ? <Link href="/configuracoes/whatsapp" className="font-medium underline">Conectar</Link> : "Avise o administrador."}
        </p>
      )}
      {semAcoes && <p role="status" className="mb-4 rounded-xl bg-warning-container px-3 py-2 text-sm text-on-warning-container">Para editar, apagar, encaminhar e reagir, rode no Supabase a migration 0024.</p>}
      {error && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">Não foi possível carregar as conversas.</p>}

      <div className="grid gap-4 lg:h-[calc(100dvh-13rem)] lg:min-h-[480px] lg:grid-cols-[300px_minmax(0,1fr)]">
        <section aria-label="Lista de conversas" className={cn("min-h-0 overflow-y-auto rounded-2xl bg-card ring-1 ring-border/80", atual && "hidden lg:block")}>
          {conversas.length === 0 && !error && <p className="p-6 text-center text-sm text-muted-foreground">Nenhuma conversa aqui.</p>}
          <form role="search" action="/conversas" className="sticky top-0 border-b border-border bg-card p-2">
            <input type="hidden" name="f" value={filtro} />
            <input type="search" name="q" defaultValue={busca} aria-label="Buscar conversa pelo nome" placeholder="Buscar pelo nome" className="h-9 w-full rounded-xl border border-input bg-surface-low px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-primary/15" />
          </form>
          <ul className="divide-y divide-border">
            {conversas.map((c) => (
              <li key={c.id}>
                <Link href={`/conversas?f=${filtro}&c=${c.id}${comBusca}`} aria-current={c.id === idAberta ? "true" : undefined} className={cn("flex items-start gap-3 px-4 py-3 hover:bg-surface-low", c.id === idAberta && "bg-surface-container")}>
                  <div className="min-w-0 flex-1">
                    <p className={cn("truncate text-sm", c.nao_lidas > 0 ? "font-semibold" : "font-medium")}>{c.clientes.nome}</p>
                    <p className={cn("truncate text-xs", c.motivo_transbordo ? "font-medium text-warning" : "text-muted-foreground")}>
                      {c.motivo_transbordo ? "Precisa de atendimento" : c.modo === "bot" ? "Com o assistente" : `Com ${c.usuarios?.nome ?? "a equipe"}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <time dateTime={c.ultima_mensagem_em} className="font-mono text-xs text-muted-foreground tabular-nums">{quando(c.ultima_mensagem_em)}</time>
                    {c.fixada_em && <Pin className="size-3 text-muted-foreground" aria-label="Fixada" />}
                    {c.nao_lidas > 0 && <span className="rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground tabular-nums" aria-label={`${c.nao_lidas} não lidas`}>{c.nao_lidas}</span>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        {atual ? (
          <Atendimento key={atual.id} c={atual} fixada={Boolean(conversas.find((c) => c.id === atual.id)?.fixada_em)} comAcoes={!semAcoes} filtro={filtro} fuso={perfil.fusoHorario} assinatura={perfil.nome} usuarioId={perfil.id} />
        ) : (
          <div className="hidden lg:block">
            <EstadoVazio texto={idAberta ? "Conversa não encontrada." : conversas.length ? "Escolha uma conversa." : "Quando um cliente escrever para o número da clínica, a conversa aparece aqui."} />
          </div>
        )}
      </div>
    </>
  );
}

const COLUNAS_ACOES = "tipo, provedor_id, provedor_extras, resposta_a, encaminhada, editada_em, apagada_em, favorita, reacao_cliente, reacao_equipe, entrega";

async function lerMensagens(conversaId: string): Promise<Mensagem[]> {
  const supabase = await criarClienteServidor();
  const buscar = (colunas: string, acoes = false) => {
    let q = supabase.from("mensagens").select(colunas).eq("conversa_id", conversaId);
    if (acoes) q = q.is("oculta_em", null);
    return q.order("created_at", { ascending: false }).limit(LIMITE_MENSAGENS);
  };
  const base = "id, autor, autor_id, texto_cifrado, status, erro, created_at";
  let r = await buscar(`${base}, midia_mime, midia_tamanho, ${COLUNAS_ACOES}`, true);
  if (r.error?.code === "42703") r = await buscar(`${base}, midia_mime, midia_tamanho`); // sem a migration 0024
  if (r.error?.code === "42703") r = await buscar(base); // banco ainda sem a migration 0021: mostra só o texto
  return (r.data ?? []) as unknown as Mensagem[];
}

/** Mensagens citadas que são mais antigas que as mostradas. */
async function lerCitadas(conversaId: string, mensagens: Mensagem[]): Promise<Map<string, Mensagem>> {
  const mapa = new Map(mensagens.map((m) => [m.id, m]));
  const faltam = [...new Set(mensagens.flatMap((m) => (m.resposta_a && !mapa.has(m.resposta_a) ? [m.resposta_a] : [])))];
  if (faltam.length) {
    const { data } = await (await criarClienteServidor()).from("mensagens").select("id, autor, autor_id, texto_cifrado, apagada_em, oculta_em").eq("conversa_id", conversaId).in("id", faltam);
    for (const m of (data ?? []) as unknown as (Mensagem & { oculta_em: string | null })[]) if (!m.oculta_em) mapa.set(m.id, m);
  }
  return mapa;
}

async function Atendimento({ c, fixada, comAcoes, filtro, fuso, assinatura, usuarioId }: { c: Conversa; fixada: boolean; comAcoes: boolean; filtro: Filtro; fuso: string; assinatura: string; usuarioId: string }) {
  const supabase = await criarClienteServidor();
  const cliente = c.clientes;
  const [msgs, etapas, tags, marcadas, ags, usuarios] = await Promise.all([
    lerMensagens(c.id),
    supabase.from("etapas_funil").select("id, nome").order("ordem"),
    supabase.from("tags").select("id, nome").order("nome"),
    supabase.from("cliente_tags").select("tag_id").eq("cliente_id", cliente.id),
    supabase.from("agendamentos").select("id, inicio, status, servicos(nome)").eq("cliente_id", cliente.id).order("inicio", { ascending: false }).limit(5),
    supabase.from("usuarios").select("id, nome"),
  ]);
  const mensagens = msgs.reverse();
  const citadas = await lerCitadas(c.id, mensagens);
  const nomes = new Map((usuarios.data ?? []).map((u) => [u.id as string, u.nome as string]));
  const agendamentos = (ags.data ?? []) as unknown as { id: string; inicio: string; status: StatusAgendamento; servicos: { nome: string } | null }[];
  const fmt = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: fuso });
  // o servidor pode ter caído no meio do envio
  const limiteEnvio = new Date(new Date().getTime() - 2 * 60_000);
  const encerrada = c.status === "encerrada";
  const autor = (m: Mensagem) => ({ cliente: cliente.nome, bot: "Assistente", usuario: (m.autor_id && nomes.get(m.autor_id)) || "Equipe", celular: "Pelo celular", sistema: "Automática" })[m.autor];

  return (
    <div className="grid min-h-0 gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
      <MarcarLida id={c.id} naoLidas={c.nao_lidas} />
      <section aria-label={`Conversa com ${cliente.nome}`} className="flex h-[75dvh] min-h-0 flex-col rounded-2xl bg-card ring-1 ring-border/80 lg:h-auto">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Link href={`/conversas?f=${filtro}`} aria-label="Voltar para a lista" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "lg:hidden")}><ArrowLeft /></Link>
            <div className="min-w-0">
              <h2 className="truncate font-heading text-base font-semibold">{cliente.nome}</h2>
              <p className="text-xs text-muted-foreground">{formatarTelefone(cliente.telefone_e164)}</p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <AcoesConversa id={c.id} encerrada={encerrada} />
            {comAcoes && <MenuConversa id={c.id} fixada={fixada} voltar={`/conversas?f=${filtro}`} />}
          </div>
        </header>
        {c.motivo_transbordo && (
          <p className="flex items-start gap-2 bg-warning-container px-4 py-2 text-sm text-on-warning-container"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> <span className="whitespace-pre-line">{c.motivo_transbordo}</span></p>
        )}
        <RedacaoProvider>
        <Rolagem chave={mensagens.at(-1)?.id ?? ""}>
          {mensagens.length === LIMITE_MENSAGENS && <p className="text-center text-xs text-muted-foreground">Mostrando as {LIMITE_MENSAGENS} mensagens mais recentes.</p>}
          {mensagens.length === 0 && <p className="m-auto text-sm text-muted-foreground">Nenhuma mensagem ainda.</p>}
          {mensagens.map((m) => {
            const texto = ler(m.texto_cifrado);
            const citada = m.resposta_a ? citadas.get(m.resposta_a) : undefined;
            const conteudo = (
              <>
                {m.encaminhada && !m.apagada_em && <p className="mb-1 flex items-center gap-1 text-xs italic opacity-75"><Forward className="size-3" aria-hidden="true" /> Encaminhada</p>}
                {citada && !m.apagada_em && <Citacao id={citada.id} autor={autor(citada)} texto={citada.apagada_em ? "Mensagem apagada" : ler(citada.texto_cifrado)} />}
                {m.apagada_em ? (
                  <p className="flex items-center gap-1.5 italic opacity-75"><Ban className="size-3.5 shrink-0" aria-hidden="true" /> {m.autor === "cliente" ? "O cliente apagou esta mensagem" : "Mensagem apagada"}</p>
                ) : m.midia_mime ? (
                  <Midia id={m.id} mime={m.midia_mime} tamanho={m.midia_tamanho ?? null} texto={texto} />
                ) : (
                  <p className="whitespace-pre-wrap break-words">{texto}</p>
                )}
                <p className="mt-1 flex items-center gap-1 text-xs opacity-75">
                  {m.favorita && <Star className="size-3 fill-current" aria-label="Favorita" />}
                  {m.autor === "bot" && <Bot className="size-3" aria-hidden="true" />}
                  {m.autor !== "cliente" && `${autor(m)} · `}
                  {m.editada_em && !m.apagada_em && "Editada · "}
                  <time dateTime={m.created_at}>{fmt.format(new Date(m.created_at))}</time>
                  {m.status === "enviando" && (new Date(m.created_at) < limiteEnvio ? " · envio não confirmado" : " · enviando")}
                  {m.status === "enviada" && m.entrega !== undefined && !m.apagada_em && (m.entrega > 0 ? <CheckCheck className={cn("size-3.5", m.entrega === 2 && "text-sky-600")} aria-label={m.entrega === 2 ? "Lida" : "Entregue"} /> : <Check className="size-3.5" aria-label="Enviada" />)}
                </p>
                {m.status === "falhou" && <p className="mt-1 text-xs font-medium text-destructive">Não enviada. {m.erro}</p>}
              </>
            );
            if (!comAcoes || m.apagada_em) return <div key={m.id} id={`m-${m.id}`} className={cn("max-w-[80%] rounded-2xl px-3.5 py-2 text-sm", m.autor === "cliente" ? "self-start bg-surface-container" : "self-end bg-success-container text-on-success-container")}>{conteudo}</div>;
            return (
              <Balao
                key={m.id}
                m={{
                  id: m.id,
                  minha: m.autor !== "cliente",
                  autor: autor(m),
                  texto,
                  temArquivo: Boolean(m.midia_mime),
                  noWhatsapp: estaNoWhatsapp(m),
                  favorita: Boolean(m.favorita),
                  editavel: podeEditar(m, usuarioId),
                  apagavel: podeApagarParaTodos(m),
                  encaminhavel: podeEncaminhar(m),
                  reacaoCliente: m.reacao_cliente ?? null,
                  reacaoEquipe: m.reacao_equipe ?? null,
                }}
              >
                {conteudo}
              </Balao>
            );
          })}
        </Rolagem>
        <Responder id={c.id} assinatura={assinatura} avisoBot={!encerrada} />
        </RedacaoProvider>
      </section>

      <aside aria-label="Dados do cliente" className="min-h-0 space-y-5 overflow-y-auto rounded-2xl bg-card p-4 ring-1 ring-border/80">
        <EtapaCliente clienteId={cliente.id} etapaId={cliente.etapa_funil_id} etapas={(etapas.data ?? []) as { id: string; nome: string }[]} />
        <TagsCliente clienteId={cliente.id} tags={(tags.data ?? []) as { id: string; nome: string }[]} marcadas={(marcadas.data ?? []).map((t) => t.tag_id as string)} />
        <div className="space-y-1.5">
          <h3 className="text-xs font-medium text-muted-foreground">Consultas</h3>
          {agendamentos.length === 0 && <p className="text-sm">Nenhuma consulta.</p>}
          <ul className="space-y-2 text-sm">
            {agendamentos.map((a) => (
              <li key={a.id}>
                <Link href={`/agenda/${a.id}`} className="hover:underline">{fmt.format(new Date(a.inicio))} · {a.servicos?.nome}</Link>
                <span className="block text-xs text-muted-foreground">{ROTULO_STATUS_AG[a.status]}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={`/agenda/novo?cliente=${cliente.id}`} className={buttonVariants({ size: "sm" })}><CalendarPlus /> Agendar</Link>
          <Link href={`/clientes/${cliente.id}`} className={buttonVariants({ size: "sm", variant: "outline" })}>Abrir ficha</Link>
        </div>
      </aside>
    </div>
  );
}
