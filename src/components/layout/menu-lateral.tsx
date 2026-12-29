"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  BarChart3,
  BellRing,
  CalendarDays,
  DoorOpen,
  Filter,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  MessagesSquare,
  Settings,
  Sparkles,
  Stethoscope,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { sair } from "@/modules/auth/actions";

const ICONES: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard,
  agenda: CalendarDays,
  conversas: MessagesSquare,
  lembretes: BellRing,
  clientes: Users,
  funil: Filter,
  campanhas: Megaphone,
  relatorios: BarChart3,
  servicos: Stethoscope,
  profissionais: UserRound,
  salas: DoorOpen,
  configuracoes: Settings,
};

export type ItemMenuUI = { href: string; rotulo: string; icone: string };

function iniciais(nome: string) {
  return nome
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

function MarcaPainel({ clinica }: { clinica: string }) {
  return (
    <div className="flex flex-col gap-3">
      <Link href="/dashboard" className="flex items-center gap-2.5 px-1">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <Sparkles className="size-4" aria-hidden="true" />
        </div>
        <div className="flex items-baseline gap-1.5 min-w-0">
          <span className="font-heading text-lg font-semibold tracking-tight text-foreground">Aura</span>
          <span className="rounded-full bg-surface-variant px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            SaaS
          </span>
        </div>
      </Link>

      <div className="rounded-xl bg-surface-low px-3 py-2">
        <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Unidade ativa</p>
        <p className="truncate text-sm font-semibold text-foreground" title={clinica}>
          {clinica}
        </p>
      </div>
    </div>
  );
}

function Navegacao({ itens, aoNavegar }: { itens: ItemMenuUI[]; aoNavegar?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Navegação principal" className="-mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain px-1 py-0.5 [scrollbar-width:thin]">
      {itens.map((item) => {
        const Icone = ICONES[item.icone] ?? LayoutDashboard;
        const ativo = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={aoNavegar}
            aria-current={ativo ? "page" : undefined}
            className={cn(
              "flex shrink-0 items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-medium transition-colors duration-150 ease-out",
              ativo
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-surface-low hover:text-foreground",
            )}
          >
            <Icone className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{item.rotulo}</span>
          </Link>
        );
      })}
    </nav>
  );
}

function RodapeUsuario({ nome, papel }: { nome: string; papel: string }) {
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex items-center gap-2.5 px-2 py-1">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-variant text-xs font-semibold text-primary">
          {iniciais(nome) || "CL"}
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-foreground">{nome}</p>
          <p className="truncate text-xs text-muted-foreground">{papel}</p>
        </div>
      </div>
      <form action={sair}>
        <Button
          type="submit"
          variant="ghost"
          className="w-full justify-start gap-2.5 rounded-full px-3.5 text-muted-foreground hover:text-foreground"
        >
          <LogOut className="size-4" aria-hidden="true" />
          Sair
        </Button>
      </form>
    </div>
  );
}

export function MenuLateral({
  itens,
  clinica,
  nome,
  papel,
}: {
  itens: ItemMenuUI[];
  clinica: string;
  nome: string;
  papel: string;
}) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      {/* Desktop */}
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-5 border-r border-border bg-sidebar p-4 md:flex">
        <MarcaPainel clinica={clinica} />
        <Navegacao itens={itens} />
        <RodapeUsuario nome={nome} papel={papel} />
      </aside>

      {/* Celular: barra superior + gaveta */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5 md:hidden">
        <div className="flex items-center gap-3 min-w-0">
          <Sheet open={aberto} onOpenChange={setAberto}>
            <SheetTrigger render={<Button variant="outline" size="icon" aria-label="Abrir menu" />}>
              <Menu />
            </SheetTrigger>
            <SheetContent side="left" className="flex flex-col gap-5 bg-sidebar p-4">
              <SheetTitle className="sr-only">{clinica}</SheetTitle>
              <MarcaPainel clinica={clinica} />
              <Navegacao itens={itens} aoNavegar={() => setAberto(false)} />
              <RodapeUsuario nome={nome} papel={papel} />
            </SheetContent>
          </Sheet>
          <div className="min-w-0">
            <p className="truncate font-heading text-base font-semibold text-foreground">{clinica}</p>
          </div>
        </div>
        <span className="rounded-full bg-surface-variant px-2.5 py-0.5 text-[11px] font-medium text-primary shrink-0">
          Aura
        </span>
      </header>
    </>
  );
}
