import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Card, CardContent } from "@/components/ui/card";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { FormCampanha } from "./form-campanha";

export const metadata = { title: "Nova campanha" };

export default async function NovaCampanhaPage() {
  await exigirPerfil(PODE_ADMINISTRAR);
  const { data } = await (await criarClienteServidor()).from("tags").select("id, nome").order("nome");
  return (
    <>
      <CabecalhoPagina titulo="Nova campanha" descricao="Envie uma mensagem de WhatsApp para um grupo de clientes que autorizou receber novidades." />
      <Card>
        <CardContent className="pt-6"><FormCampanha tags={(data ?? []) as { id: string; nome: string }[]} /></CardContent>
      </Card>
    </>
  );
}
