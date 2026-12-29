import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { sair } from "@/modules/auth/actions";

export const metadata = { title: "Sem acesso" };

export default function SemAcessoPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4 text-center">
      <h1 className="text-2xl font-semibold">Sem acesso</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        Seu perfil não tem permissão para esta página, ou sua conta foi desativada. Se acha que isso é um engano, fale
        com o administrador da clínica.
      </p>
      <div className="flex gap-2">
        <Link href="/dashboard" className={buttonVariants()}>
          Voltar ao início
        </Link>
        <form action={sair}>
          <Button type="submit" variant="outline">
            Sair
          </Button>
        </form>
      </div>
    </main>
  );
}
