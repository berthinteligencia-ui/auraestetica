"use client";

import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type BaseProps = { name: string; label: string; erro?: string; dica?: string; className?: string };

export function Campo({
  name,
  label,
  erro,
  dica,
  className,
  ...props
}: BaseProps & Omit<React.ComponentProps<"input">, "name">) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={props.id ?? name}>{label}</Label>
      <Input id={name} name={name} aria-invalid={Boolean(erro)} {...props} />
      {dica && !erro && <p className="text-xs text-muted-foreground">{dica}</p>}
      {erro && <p className="text-xs text-destructive">{erro}</p>}
    </div>
  );
}

export function CampoTexto({
  name,
  label,
  erro,
  dica,
  className,
  ...props
}: BaseProps & Omit<React.ComponentProps<"textarea">, "name">) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={name}>{label}</Label>
      <Textarea id={name} name={name} aria-invalid={Boolean(erro)} {...props} />
      {dica && !erro && <p className="text-xs text-muted-foreground">{dica}</p>}
      {erro && <p className="text-xs text-destructive">{erro}</p>}
    </div>
  );
}

/** <select> nativo estilizado: funciona bem em formulários e no celular. */
export function Selecao({
  name,
  label,
  erro,
  className,
  children,
  ...props
}: BaseProps & Omit<React.ComponentProps<"select">, "name">) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={name}>{label}</Label>
      <select
        id={name}
        name={name}
        aria-invalid={Boolean(erro)}
        className="h-10 w-full rounded-xl border border-input bg-surface-low px-3 text-sm outline-none focus-visible:border-primary focus-visible:bg-card focus-visible:ring-3 focus-visible:ring-primary/15 disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30"
        {...props}
      >
        {children}
      </select>
      {erro && <p className="text-xs text-destructive">{erro}</p>}
    </div>
  );
}

export function CampoCheck({
  name,
  label,
  dica,
  defaultChecked,
}: {
  name: string;
  label: string;
  dica?: string;
  defaultChecked?: boolean;
}) {
  return (
    <label className="flex items-start gap-2.5 text-sm">
      <input type="checkbox" name={name} defaultChecked={defaultChecked} className="mt-0.5 size-4 rounded border-input" />
      <span>
        {label}
        {dica && <span className="block text-xs text-muted-foreground">{dica}</span>}
      </span>
    </label>
  );
}

export function BotaoEnviar({
  children,
  variante = "default",
  className,
}: {
  children: React.ReactNode;
  variante?: "default" | "destructive" | "outline" | "secondary";
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variante} disabled={pending} className={className}>
      {pending && <Loader2 className="animate-spin" />}
      {children}
    </Button>
  );
}

export function AlertaForm({ estado }: { estado: { erro?: string; ok?: boolean; mensagem?: string } }) {
  if (estado.erro)
    return (
      <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
        {estado.erro}
      </p>
    );
  if (estado.ok && estado.mensagem)
    return (
      <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-400">
        {estado.mensagem}
      </p>
    );
  return null;
}
