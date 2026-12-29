import Link from "next/link";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { criarClienteServidor } from "@/lib/supabase/server";
import { chavesSalvas } from "@/modules/agente/dados";
import { gastoDoMes } from "@/modules/marketing/dados";
import type { ConfigMarketing } from "@/modules/marketing/tipos";
import { FormConfig, FormGemini } from "./forms";

export const metadata = { title: "Configurar equipe de marketing" };

const externo = "font-medium underline underline-offset-2";

export default async function ConfigurarPage({ searchParams }: { searchParams: Promise<{ salvo?: string; chave?: string }> }) {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  const sp = await searchParams;
  const db = await criarClienteServidor();
  const [{ data: cfg }, { data: prof }, { data: ig }, { chaves }, gasto] = await Promise.all([
    db.from("marketing_config").select("automatico, publico, tom, objetivos, evitar, assinatura, posts_semana, gerar_midia, limite_mensal_usd").maybeSingle(),
    db.from("profissionais").select("nome, registro_conselho").eq("ativo", true).not("registro_conselho", "is", null).order("nome").limit(1).maybeSingle(),
    criarClienteAdmin().from("marketing_instagram").select("usuario, erro").eq("clinica_id", perfil.clinicaId).maybeSingle(),
    chavesSalvas(perfil.clinicaId),
    gastoDoMes(perfil.clinicaId).catch(() => null),
  ]);

  return (
    <>
      <CabecalhoPagina titulo="Configurar equipe" descricao="O que os agentes precisam saber e as contas que eles usam." />
      <AvisoSalvo mostrar={sp.salvo === "1"} />
      <AvisoSalvo mostrar={sp.chave === "1"} texto="Chave do Gemini salva." />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Sobre a clínica</CardTitle></CardHeader>
          <CardContent><FormConfig c={cfg as ConfigMarketing | null} exemplo={prof ? `${prof.nome} · ${prof.registro_conselho}` : "Dra. Ana Lima · CRO-SP 12345"} /></CardContent>
        </Card>
        <div className="space-y-6">
          <Card id="instagram">
            <CardHeader><CardTitle>Instagram</CardTitle></CardHeader>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <div>
                <p className="font-semibold">{ig ? `@${ig.usuario}` : "Nenhuma conta conectada"}</p>
                {ig?.erro ? <p role="alert" className="text-destructive">{ig.erro}</p> : <p className="text-muted-foreground">{ig ? "Conectado." : "Sem ela, a equipe prepara os posts, mas não publica."}</p>}
              </div>
              <Link href="/configuracoes/instagram" className={buttonVariants({ variant: "outline", size: "sm" })}>{ig && !ig.erro ? "Gerenciar" : "Conectar"}</Link>
            </CardContent>
          </Card>
          <Card id="gemini">
            <CardHeader><CardTitle>Criação de imagens e vídeos</CardTitle></CardHeader>
            <CardContent className="space-y-4 text-sm">
              <p className="text-muted-foreground">
                {chaves.gemini ? <>Chave do Gemini cadastrada (final <span className="font-mono">{chaves.gemini}</span>).</> : <>Usa o Gemini, do Google. Crie a chave em <a className={externo} href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>.</>} Imagem e vídeo exigem <strong>pagamento ativo</strong> na conta do Google.
              </p>
              {gasto !== null && cfg && <p>Gasto estimado neste mês: <strong>US$ {gasto.toFixed(2).replace(".", ",")}</strong> de US$ {Number(cfg.limite_mensal_usd).toFixed(2).replace(".", ",")}. Os textos são cobrados à parte, pela IA do assistente.</p>}
              <FormGemini />
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
