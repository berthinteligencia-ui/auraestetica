import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { AbasCampanhas } from "./abas-campanhas";

export default async function CampanhasLayout({ children }: { children: React.ReactNode }) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  return (
    <>
      <AbasCampanhas admin={PODE_ADMINISTRAR.includes(perfil.papel)} />
      {children}
    </>
  );
}
