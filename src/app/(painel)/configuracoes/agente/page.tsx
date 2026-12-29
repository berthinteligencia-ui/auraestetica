import Link from "next/link";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { chavesSalvas } from "@/modules/agente/dados";
import { DADOS_PROVEDOR, ehProvedor } from "@/modules/agente/ia";
import { situacao } from "@/modules/whatsapp/conexao";
import { FormIa } from "./form-ia";
import { FormAgente, type ConfigAgenteForm } from "./form-agente";

export const metadata = { title: "Assistente de IA" };

export default async function AgentePage({ searchParams }: { searchParams: Promise<{ salvo?: string }> }) {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  const { salvo } = await searchParams;
  const supabase = await criarClienteServidor();
  const [{ data: escolha }, { chaves, bancoAtualizado }] = await Promise.all([supabase.from("config_agente").select("provedor, modelo").maybeSingle(), chavesSalvas(perfil.clinicaId)]);
  const provedor = ehProvedor(escolha?.provedor) ? escolha.provedor : "claude";
  const { data } = await supabase.from("config_agente").select("*").maybeSingle();
  const config = (data as ConfigAgenteForm | null) ?? { ativo: false, nome: "Aura", instrucoes: "", pode_agendar: true, limite_diario: 40 };
  const faltaComportamento = Boolean(data) && config.comportamento === undefined;
  return (
    <>
      <CabecalhoPagina titulo="Assistente de IA" descricao="Atende os clientes no WhatsApp, cuida da agenda e chama a equipe quando precisa." />
      <AvisoSalvo mostrar={salvo === "1"} />
      <div className="mb-5 max-w-2xl space-y-2">
        {!bancoAtualizado ? (
          <p className="rounded-xl bg-warning-container px-3 py-2 text-sm text-on-warning-container">O banco de dados está desatualizado: rode no Supabase a migration 0022 para escolher a IA.</p>
        ) : (
          !chaves[provedor] && <p className="rounded-xl bg-warning-container px-3 py-2 text-sm text-on-warning-container">Escolha a IA e salve a chave de API para ligar o assistente.</p>
        )}
        {faltaComportamento && (
          <p className="rounded-xl bg-warning-container px-3 py-2 text-sm text-on-warning-container">Para definir o comportamento do assistente, rode no Supabase o arquivo supabase/atualizar-0034.sql e atualize esta página.</p>
        )}
        {(await situacao(perfil.clinicaId)).status !== "conectado" && (
          <p className="rounded-xl bg-warning-container px-3 py-2 text-sm text-on-warning-container">
            O WhatsApp não está conectado. <Link href="/configuracoes/whatsapp" className="font-medium underline">Conectar</Link>
          </p>
        )}
      </div>
      <div className="space-y-6">
        <FormIa provedorAtual={provedor} modeloAtual={(escolha?.modelo as string | undefined) ?? "claude-opus-5-6"} chaves={chaves} />
        <FormAgente config={config} />
      </div>
      <p className="mt-5 max-w-2xl text-xs text-muted-foreground">
        As mensagens das conversas atendidas pelo assistente são processadas pela {DADOS_PROVEDOR[provedor].empresa} ({DADOS_PROVEDOR[provedor].rotulo}). Inclua esse uso no seu aviso de privacidade.
      </p>
    </>
  );
}
