import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { FormImportar } from "./form-importar";

export const metadata = { title: "Importar clientes" };

export default async function ImportarPage() {
  await exigirPerfil(PODE_EDITAR_CLIENTES);
  return (
    <>
      <CabecalhoPagina titulo="Importar clientes" descricao="Cadastre vários clientes de uma vez a partir de uma planilha CSV." />
      <Card className="mb-6">
        <CardHeader><CardTitle>Como preparar o arquivo</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>Primeira linha com os nomes das colunas. Obrigatórias: <strong>nome</strong> e <strong>telefone</strong>. Opcionais: <strong>email</strong>, <strong>origem</strong> e <strong>data_nascimento</strong> (AAAA-MM-DD ou DD/MM/AAAA).</p>
          <p>Separador vírgula ou ponto e vírgula (o Excel em português salva com ponto e vírgula). Até 2.000 linhas e 900 KB por arquivo.</p>
          <p>Telefones que já existem na clínica são mantidos como estão. Os novos entram como <em>Lead</em>, na etapa <em>Novo</em> do funil.</p>
          <p className="font-medium text-foreground">Atenção (LGPD): a importação NÃO registra consentimento. Clientes importados só passam a receber campanhas de marketing depois que o consentimento de marketing for registrado na ficha de cada um.</p>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="pt-6"><FormImportar /></CardContent>
      </Card>
    </>
  );
}
