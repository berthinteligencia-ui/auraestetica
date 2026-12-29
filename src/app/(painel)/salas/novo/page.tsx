import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarSala } from "@/modules/salas/actions";
import { FormSala } from "../form-sala";

export const metadata = { title: "Nova sala" };

export default async function NovaSalaPage() {
  await exigirPerfil(PODE_ADMINISTRAR);
  return (
    <>
      <CabecalhoPagina titulo="Nova sala" />
      <FormSala acao={criarSala} />
    </>
  );
}
