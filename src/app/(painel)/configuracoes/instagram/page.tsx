import Link from "next/link";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { desconectarInstagram } from "@/modules/marketing/actions";
import { FormInstagram } from "./form-instagram";

export const metadata = { title: "Instagram" };

export default async function InstagramPage({ searchParams }: { searchParams: Promise<{ conectado?: string; desconectado?: string }> }) {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  const sp = await searchParams;
  const { data: ig, error } = await criarClienteAdmin().from("marketing_instagram").select("usuario, expira_em, erro").eq("clinica_id", perfil.clinicaId).maybeSingle();
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: perfil.fusoHorario });

  return (
    <>
      <CabecalhoPagina titulo="Instagram" descricao="Conecte a conta da clínica para a equipe de marketing publicar e acompanhar os resultados." />
      <AvisoSalvo mostrar={sp.conectado === "1"} texto="Instagram conectado." />
      <AvisoSalvo mostrar={sp.desconectado === "1"} texto="Instagram desconectado." />
      {error ? (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">Não foi possível abrir a conexão do Instagram. Se ainda não fez isso, rode o arquivo <strong>supabase/atualizar-0030-e-0031.sql</strong> no SQL Editor do Supabase e atualize esta página.</p>
      ) : (
        <div className="space-y-6">
          {ig && (
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2">Conta conectada <Badge variant={ig.erro ? "destructive" : "default"}>{ig.erro ? "Precisa reconectar" : "Conectada"}</Badge></CardTitle></CardHeader>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 text-sm">
                <div>
                  <p className="font-semibold">@{ig.usuario}</p>
                  {ig.erro ? <p role="alert" className="text-destructive">{ig.erro}</p> : <p className="text-muted-foreground">O acesso vale até {fmt.format(new Date(ig.expira_em))} e se renova sozinho enquanto o sistema estiver ligado.</p>}
                </div>
                <form action={desconectarInstagram}><Button type="submit" variant="outline" size="sm">Desconectar</Button></form>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader><CardTitle>{ig ? "Conectar de novo ou trocar de conta" : "Conectar a conta da clínica"}</CardTitle></CardHeader>
            <CardContent className="space-y-4 text-sm">
              <ol className="list-decimal space-y-2 pl-5 text-muted-foreground">
                <li>No aplicativo do Instagram, deixe a conta da clínica como <strong>profissional</strong> (Empresa) e pública.</li>
                <li>Entre em <a className="font-medium underline underline-offset-2" href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">developers.facebook.com/apps</a> e crie um aplicativo: caso de uso <strong>Outro</strong>, tipo <strong>Empresa (Business)</strong>.</li>
                <li>No aplicativo, em <strong>Instagram</strong>, clique em <strong>Configurar</strong> e abra <strong>API setup with Instagram login</strong>.</li>
                <li>Adicione a conta da clínica e, ao lado dela, clique em <strong>Generate token</strong>. Aceite todas as permissões, inclusive publicar conteúdo e ver estatísticas.</li>
                <li>Copie o código e cole aqui.</li>
              </ol>
              <FormInstagram />
              <p className="text-xs text-muted-foreground">É a conexão oficial e gratuita da Meta. Robôs que entram com a sua senha são proibidos pelo Instagram e podem fazer a clínica perder a conta.</p>
            </CardContent>
          </Card>
          <p className="text-sm text-muted-foreground">Conectar não publica nada: cada post precisa da aprovação de um administrador em <Link href="/campanhas/equipe" className="underline">Campanhas → Equipe de marketing</Link>.</p>
        </div>
      )}
    </>
  );
}
