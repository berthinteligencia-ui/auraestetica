"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const ABAS = [
  { href: "/agenda", rotulo: "Agenda", exato: true },
  { href: "/agenda/novo", rotulo: "Novo agendamento" },
  { href: "/agenda/bloqueios", rotulo: "Bloqueios e folgas" },
  { href: "/agenda/espera", rotulo: "Lista de espera" },
  { href: "/agenda/google", rotulo: "Google Agenda" },
];

export function AbasAgenda({ podeEditar }: { podeEditar: boolean }) {
  const pathname = usePathname();
  const abas = podeEditar ? ABAS : ABAS.filter((a) => a.href === "/agenda");
  if (abas.length < 2) return null;
  return (
    <nav
      aria-label="Seções da agenda"
      className="mb-6 inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-full bg-surface-low p-1"
    >
      {abas.map((a) => {
        const ativa = a.exato ? pathname === a.href : pathname.startsWith(a.href);
        return (
          <Link
            key={a.href}
            href={a.href}
            aria-current={ativa ? "page" : undefined}
            className={cn(
              "whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors duration-150 ease-out",
              ativa
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
            )}
          >
            {a.rotulo}
          </Link>
        );
      })}
    </nav>
  );
}
