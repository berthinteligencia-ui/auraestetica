import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import type { NumeroAlerta } from "@/modules/alertas/utils";
import { situacao } from "@/modules/whatsapp/conexao";
import { Alertas } from "./alertas";
import { ConexaoQr } from "./conexao-qr";

export const metadata = { title: "WhatsApp" };

export default async function WhatsappPage() {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  // service_role: a tabela não é acessível pelo navegador; o filtro por clínica vem do perfil
  const { data, error } = await criarClienteAdmin().from("alerta_numeros").select("id, nome, telefone_e164, eventos").eq("clinica_id", perfil.clinicaId).order("created_at");
  const numeros = (data ?? []).map((n): NumeroAlerta => ({ id: n.id, nome: n.nome, telefone: n.telefone_e164, eventos: n.eventos }));
  return (
    <>
      <CabecalhoPagina titulo="WhatsApp" descricao="Conecte o número da clínica direto ao sistema, como no WhatsApp Web." />
      <div className="max-w-3xl space-y-4">
        <ConexaoQr inicial={await situacao(perfil.clinicaId)} />
        {error ? (
          <p className="rounded-xl bg-warning-container px-3 py-2 text-sm text-on-warning-container">Para cadastrar quem recebe os avisos, rode no Supabase a migration 0023.</p>
        ) : (
          <Alertas numeros={numeros} />
        )}
        <ul className="list-inside list-disc space-y-1 text-sm text-muted-foreground">
          <li>O sistema precisa ficar ligado no computador da clínica para receber e enviar mensagens. Ao reiniciar, ele se reconecta sozinho.</li>
          <li>O WhatsApp continua funcionando no celular. Se a equipe responder por lá, o assistente para naquela conversa.</li>
          <li>Ao conectar, são importadas as 30 conversas mais recentes (grupos não). Use um número só da clínica: conversas pessoais também entrariam.</li>
          <li>Esta conexão não é oficial do WhatsApp: evite envios em massa, que podem bloquear o número.</li>
        </ul>
      </div>
    </>
  );
}
