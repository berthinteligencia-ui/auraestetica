import Link from "next/link";
import { RefreshCw, Unplug } from "lucide-react";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { ErroAutorizacaoGoogle, listarCalendarios, renovarAcesso, urlDeRetorno, type CalendarioGoogle } from "@/modules/google/api";
import { calendariosDaClinica, lerConfigGoogle, lerCredenciais, marcarErroAutorizacao } from "@/modules/google/dados";
import { desconectarGoogle, mapearCalendario, sincronizarGoogleAgora } from "@/modules/google/actions";
import { CopiarEndereco, FormCredenciais } from "./form-credenciais";

export const metadata = { title: "Google Agenda" };

const Aviso = ({ tipo, children }: { tipo: "ok" | "erro"; children: React.ReactNode }) => (
  <p role={tipo === "erro" ? "alert" : "status"} className={`mb-4 rounded-lg border px-3 py-2 text-sm ${tipo === "erro" ? "border-destructive/30 bg-destructive/10 text-destructive" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"}`}>{children}</p>
);

const Fora = ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href} target="_blank" rel="noreferrer" className="font-medium text-primary underline">{children}</a>;

export default async function GooglePage({ searchParams }: { searchParams: Promise<{ credenciais?: string; conectado?: string; desconectado?: string; salvo?: string; sincronizado?: string; enviados?: string; eventos?: string; erro?: string }> }) {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  const sp = await searchParams;
  const supabase = await criarClienteServidor();

  const app = await lerCredenciais(perfil.clinicaId).catch(() => null);
  let cfg = app ? await lerConfigGoogle(perfil.clinicaId).catch(() => null) : null;
  const mapeados = cfg ? await calendariosDaClinica(perfil.clinicaId) : [];
  const { data: profsBrutos } = await supabase.from("profissionais").select("id, nome").eq("ativo", true).order("nome");
  const profs = (profsBrutos ?? []) as { id: string; nome: string }[];

  let calendarios: CalendarioGoogle[] = [];
  let erroLista: string | null = null;
  if (app && cfg?.status === "conectado") {
    try {
      calendarios = await listarCalendarios(await renovarAcesso(app, cfg.refreshToken));
    } catch (e) {
      if (e instanceof ErroAutorizacaoGoogle) {
        await marcarErroAutorizacao(perfil.clinicaId, "A autorização do Google expirou ou foi revogada. Conecte novamente.");
        cfg = await lerConfigGoogle(perfil.clinicaId);
      } else erroLista = e instanceof Error ? e.message : "Não foi possível listar as agendas.";
    }
  }
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });
  const conectado = cfg?.status === "conectado";

  return (
    <>
      <CabecalhoPagina titulo="Google Agenda" descricao="Espelhe a agenda dos profissionais no Google e traga de volta remarcações e compromissos." />
      {sp.credenciais === "1" && <Aviso tipo="ok">Chave do Google testada e salva. Agora clique em “Conectar com o Google”.</Aviso>}
      {sp.conectado === "1" && <Aviso tipo="ok">Conta do Google conectada. Agora escolha a agenda de cada profissional.</Aviso>}
      {sp.desconectado === "1" && <Aviso tipo="ok">Google desconectado. Os eventos já criados continuam na agenda do Google.</Aviso>}
      {sp.salvo === "1" && <Aviso tipo="ok">Salvo.</Aviso>}
      {sp.sincronizado === "1" && <Aviso tipo="ok">Sincronização executada. O resultado de cada agenda aparece abaixo.</Aviso>}
      {sp.erro && <Aviso tipo="erro">{sp.erro}</Aviso>}

      {!app && (
        <Card className="mb-6">
          <CardHeader><CardTitle>Preparar o acesso ao Google (só na primeira vez)</CardTitle></CardHeader>
          <CardContent className="space-y-6 text-sm">
            <ol className="list-decimal space-y-3 pl-5 text-muted-foreground marker:font-semibold marker:text-foreground">
              <li><Fora href="https://console.cloud.google.com/projectcreate">Crie um projeto no Google</Fora> com a conta dona das agendas. O nome pode ser “Clínica”.</li>
              <li><Fora href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com">Abra a Google Calendar API</Fora>, confira se o projeto certo está escolhido no topo e clique em <strong>Ativar</strong>.</li>
              <li><Fora href="https://console.cloud.google.com/auth/overview">Abra a tela do Google Auth</Fora>, clique em <strong>Começar</strong>, informe o nome e o e-mail e escolha o público <strong>Externo</strong>.</li>
              <li>Em <Fora href="https://console.cloud.google.com/auth/audience">Público-alvo</Fora>, clique em <strong>Publicar aplicativo</strong>. Sem isso, a conexão cai a cada 7 dias.</li>
              <li>
                Em <Fora href="https://console.cloud.google.com/auth/clients/create">Criar cliente</Fora>, escolha <strong>Aplicativo da Web</strong>. Em <strong>URIs de redirecionamento autorizados</strong>, adicione exatamente este endereço e clique em Criar:
                <CopiarEndereco valor={urlDeRetorno()} />
              </li>
              <li>Copie o <strong>ID do cliente</strong> e a <strong>chave secreta</strong> e cole abaixo. O Google só mostra a chave secreta nessa hora.</li>
            </ol>
            <FormCredenciais idAtual={null} />
          </CardContent>
        </Card>
      )}

      {app && !cfg && (
        <Card className="mb-6">
          <CardHeader><CardTitle>Conectar conta do Google</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">Use a conta do Google que é dona das agendas da clínica. O sistema só pede permissão para ver as agendas e editar eventos.</p>
            <p className="text-muted-foreground">Se aparecer “O Google não verificou este app”, é o aplicativo que você mesmo criou: clique em <strong>Avançado</strong> e depois em <strong>Acessar</strong>. Na tela de permissões, marque todas as caixinhas.</p>
            <Link href="/api/google/conectar" prefetch={false} className={buttonVariants()}>Conectar com o Google</Link>
          </CardContent>
        </Card>
      )}

      {cfg && (
        <Card className="mb-6">
          <CardHeader className="flex-row items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2">Conta conectada <Badge variant={conectado ? "default" : "destructive"}>{conectado ? "Conectada" : "Precisa reconectar"}</Badge></CardTitle>
            <div className="flex gap-2">
              {conectado && <form action={sincronizarGoogleAgora}><Button type="submit" variant="outline" size="sm"><RefreshCw /> Sincronizar agora</Button></form>}
              <form action={desconectarGoogle}><Button type="submit" variant="outline" size="sm"><Unplug /> Desconectar</Button></form>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>{cfg.email ?? "Conta do Google"}</p>
            {!conectado && (
              <>
                <p role="alert" className="text-destructive">{cfg.erro ?? "A autorização expirou."} Apps do Google em modo “Teste” perdem o acesso a cada 7 dias.</p>
                <Link href="/api/google/conectar" prefetch={false} className={buttonVariants({ size: "sm" })}>Reconectar</Link>
              </>
            )}
            {erroLista && <p role="alert" className="text-destructive">{erroLista}</p>}
          </CardContent>
        </Card>
      )}

      {conectado && (
        <Card className="mb-6">
          <CardHeader><CardTitle>Agenda de cada profissional</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">Cada profissional precisa de uma agenda só dele. Se faltar alguma, <Fora href="https://calendar.google.com/calendar/u/0/r/settings/createcalendar">crie no Google Agenda</Fora> e atualize esta página.</p>
            {profs.length === 0 && <p className="text-sm text-muted-foreground">Cadastre profissionais primeiro.</p>}
            {profs.map((p) => {
              const m = mapeados.find((x) => x.profissionalId === p.id);
              return (
                <form key={p.id} action={mapearCalendario.bind(null, p.id)} className="grid gap-2 border-b pb-4 last:border-0 sm:grid-cols-[12rem_1fr_auto] sm:items-center">
                  <span className="font-medium">{p.nome}</span>
                  <div className="space-y-1">
                    <select name="calendario" defaultValue={m?.calendarioId ?? ""} aria-label={`Agenda do Google de ${p.nome}`} className="h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30">
                      <option value="">Sem sincronização</option>
                      {calendarios.filter((c) => c.podeEscrever).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                      {m && !calendarios.some((c) => c.id === m.calendarioId) && <option value={m.calendarioId}>{m.calendarioNome ?? m.calendarioId}</option>}
                    </select>
                    {m && (
                      <p className="text-xs text-muted-foreground">
                        {m.ultimaSincronizacaoEm ? `Última sincronização: ${fmt.format(new Date(m.ultimaSincronizacaoEm))}` : "Ainda não sincronizada"}
                        {m.ignorados > 0 && ` · ${m.ignorados} evento(s) recorrentes/sem horário ignorados`}
                      </p>
                    )}
                    {m?.ultimoErro && <p role="alert" className="text-xs text-destructive">Erro: {m.ultimoErro}</p>}
                  </div>
                  <Button type="submit" variant="secondary" size="sm">Salvar</Button>
                </form>
              );
            })}
          </CardContent>
        </Card>
      )}

      {app && (
        <details className="mb-6 rounded-2xl bg-card p-5 text-sm ring-1 ring-border/80">
          <summary className="cursor-pointer font-medium">Trocar o ID ou a chave secreta do Google</summary>
          <div className="mt-4 space-y-4">
            <div className="text-muted-foreground">Endereço de retorno cadastrado no Google: <CopiarEndereco valor={urlDeRetorno()} /></div>
            <FormCredenciais idAtual={app.clientId} />
          </div>
        </details>
      )}

      <Card>
        <CardHeader><CardTitle>Como funciona (e o que não faz)</CardTitle></CardHeader>
        <CardContent className="space-y-1.5 text-sm text-muted-foreground">
          <ul className="list-disc space-y-1.5 pl-5">
            <li><strong>Sistema → Google:</strong> cada agendamento vira um evento na agenda do profissional (título “Serviço — primeiro nome”; sem telefone, e-mail nem observações). Cancelar remove o evento.</li>
            <li><strong>Google → sistema:</strong> mudar o <em>horário de início</em> de um evento criado pelo sistema remarca a consulta, pelas mesmas regras da agenda; se não puder, vira pendência. Apagar o evento <em>não cancela</em> a consulta: vira pendência para a recepção decidir.</li>
            <li>Eventos criados direto no Google <strong>bloqueiam o horário</strong>. Se tiverem telefone/e-mail de um cliente, aparecem em <Link href="/agenda/google" className="underline">Agenda → Google Agenda</Link> para virar agendamento.</li>
            <li>A sincronização é por consulta periódica: o que muda aqui vai para o Google em cerca de 1 minuto, e o que muda no Google chega em cerca de 5. O sistema precisa estar ligado. Eventos recorrentes são ignorados.</li>
            <li>Desconectar não apaga os eventos que já estão no Google.</li>
          </ul>
        </CardContent>
      </Card>
    </>
  );
}
