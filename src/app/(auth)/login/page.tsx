import { FormLogin } from "./form-login";

export const metadata = { title: "Entrar" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  const { erro } = await searchParams;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading text-[26px] font-semibold leading-tight tracking-tight text-foreground">
          Acesse o painel da sua clínica
        </h1>
        <p className="text-sm text-muted-foreground">
          Entre com sua conta para acompanhar a agenda das salas, os clientes e as configurações da clínica.
        </p>
      </div>
      <FormLogin avisoLink={erro === "link"} />
    </div>
  );
}
