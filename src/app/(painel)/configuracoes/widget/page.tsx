import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { formatarTelefone } from "@/lib/formatos/telefone";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { lerWidget, type Widget } from "@/modules/widget/dados";
import { PainelWidget } from "./painel-widget";

export const metadata = { title: "Widget do iPhone" };

export default async function WidgetPage() {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  let widget: Widget | null = null;
  let erro: string | null = null;
  try {
    widget = await lerWidget(perfil.clinicaId);
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    erro = /schema cache|does not exist/i.test(m) ? "Para usar o widget, rode no Supabase o arquivo atualizar-0028-e-0029.sql e atualize esta página." : "Não foi possível abrir o widget agora. Tente novamente.";
    if (!/schema cache|does not exist/i.test(m)) console.error("[widget]", m.slice(0, 200));
  }
  // service_role: a tabela não é acessível pelo navegador; o filtro por clínica vem do perfil
  const { data } = await criarClienteAdmin().from("alerta_numeros").select("id, nome, telefone_e164").eq("clinica_id", perfil.clinicaId).order("created_at");
  const numeros = (data ?? []).map((n) => ({ id: n.id as string, nome: n.nome as string, telefone: formatarTelefone(n.telefone_e164 as string) }));
  const uso = widget?.usadoEm ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario }).format(new Date(widget.usadoEm)) : null;
  return (
    <>
      <CabecalhoPagina titulo="Widget do iPhone" descricao="Na tela do celular: quem espera resposta da equipe e os agendamentos cancelados." />
      <div className="max-w-3xl space-y-4">
        {erro ? <p role="alert" className="rounded-xl bg-warning-container px-3 py-2 text-sm text-on-warning-container">{erro}</p> : <PainelWidget script={widget?.script ?? null} uso={uso} numeros={numeros} />}
        <ul className="list-inside list-disc space-y-1 text-sm text-muted-foreground">
          <li>Mostra só o primeiro nome, o tratamento e o horário. Na tela bloqueada, apenas os totais.</li>
          <li>O iPhone decide quando atualizar, em geral a cada 15 minutos ou mais. O aviso na hora continua sendo o do WhatsApp.</li>
          <li>Tocar no widget abre um painel em tela cheia, com um botão para ir ao WhatsApp responder.</li>
          <li>Se alguém sair da equipe, use “Trocar código” para cortar o acesso.</li>
        </ul>
      </div>
    </>
  );
}
