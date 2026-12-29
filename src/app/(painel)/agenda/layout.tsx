import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { AbasAgenda } from "./abas-agenda";

export default async function AgendaLayout({ children }: { children: React.ReactNode }) {
  const perfil = await exigirPerfil();
  return (
    <>
      <AbasAgenda podeEditar={PODE_EDITAR_CLIENTES.includes(perfil.papel)} />
      {children}
    </>
  );
}
