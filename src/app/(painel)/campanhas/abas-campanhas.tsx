"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const EQUIPE = "/campanhas/equipe";
const ABAS = [
  { href: "/campanhas", rotulo: "WhatsApp" },
  { href: EQUIPE, rotulo: "Equipe de marketing" },
  { href: `${EQUIPE}/resultados`, rotulo: "Resultados" },
  { href: `${EQUIPE}/configurar`, rotulo: "Configurar equipe", admin: true },
];

export function AbasCampanhas({ admin }: { admin: boolean }) {
  const pathname = usePathname();
  const abas = ABAS.filter((a) => admin || !a.admin);
  // a aba mais específica vence: /campanhas/nova é WhatsApp, /campanhas/equipe/<id> é da equipe
  const ativa = abas.filter((a) => pathname === a.href || pathname.startsWith(`${a.href}/`)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <nav aria-label="Seções de campanhas" className="mb-6 inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-full bg-surface-low p-1">
      {abas.map((a) => (
        <Link
          key={a.href}
          href={a.href}
          aria-current={a.href === ativa ? "page" : undefined}
          className={cn(
            "whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors duration-150 ease-out",
            a.href === ativa ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
          )}
        >
          {a.rotulo}
        </Link>
      ))}
    </nav>
  );
}
