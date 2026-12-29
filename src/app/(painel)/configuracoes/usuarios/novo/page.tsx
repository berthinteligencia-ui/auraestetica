import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { convidarUsuario } from "@/modules/usuarios/actions";
import { FormUsuario } from "../form-usuario";

export const metadata = { title: "Convidar usuário" };

export default async function ConvidarUsuarioPage() {
  await exigirPerfil(PODE_ADMINISTRAR);
  return (
    <>
      <CabecalhoPagina titulo="Convidar usuário" />
      <FormUsuario acao={convidarUsuario} />
    </>
  );
}
