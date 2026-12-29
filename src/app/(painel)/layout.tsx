import { MenuLateral } from "@/components/layout/menu-lateral";
import { MENU } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";

export default async function PainelLayout({ children }: { children: React.ReactNode }) {
  const perfil = await exigirPerfil();
  const itens = MENU.filter((i) => i.papeis.includes(perfil.papel)).map(({ href, rotulo, icone }) => ({
    href,
    rotulo,
    icone,
  }));

  return (
    <div className="flex min-h-dvh flex-col bg-background md:flex-row">
      <MenuLateral itens={itens} clinica={perfil.clinicaNome} nome={perfil.nome} papel={perfil.papelNome} />
      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1360px] p-4 md:p-8">{children}</div>
      </main>
    </div>
  );
}
