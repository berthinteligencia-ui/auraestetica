export const PAPEIS = ["admin", "atendente", "profissional", "financeiro"] as const;
export type Papel = (typeof PAPEIS)[number];

export const ROTULO_PAPEL: Record<Papel, string> = {
  admin: "Administrador",
  atendente: "Atendente",
  profissional: "Profissional",
  financeiro: "Financeiro",
};

export const DESCRICAO_PAPEL: Record<Papel, string> = {
  admin: "Acesso total: usuários, configurações, integrações e dados.",
  atendente: "Recepção: agenda, clientes e conversas do WhatsApp.",
  profissional: "Vê a própria agenda e os clientes que atende.",
  financeiro: "Cobranças, caixa, comissões e relatórios.",
};

export type ItemMenu = { href: string; rotulo: string; icone: string; papeis: readonly Papel[] };

/** Menu do painel. Ao ganhar novas fases (agenda, inbox, financeiro) basta incluir itens aqui. */
export const MENU: readonly ItemMenu[] = [
  { href: "/dashboard", rotulo: "Dashboard", icone: "dashboard", papeis: PAPEIS },
  { href: "/agenda", rotulo: "Agenda", icone: "agenda", papeis: PAPEIS },
  { href: "/conversas", rotulo: "Conversas", icone: "conversas", papeis: ["admin", "atendente"] },
  { href: "/lembretes", rotulo: "Lembretes", icone: "lembretes", papeis: ["admin", "atendente"] },
  { href: "/clientes", rotulo: "Clientes", icone: "clientes", papeis: PAPEIS },
  { href: "/funil", rotulo: "Funil", icone: "funil", papeis: ["admin", "atendente"] },
  { href: "/campanhas", rotulo: "Campanhas", icone: "campanhas", papeis: ["admin", "atendente"] },
  { href: "/relatorios", rotulo: "Relatórios", icone: "relatorios", papeis: ["admin", "atendente", "profissional"] },
  { href: "/servicos", rotulo: "Serviços", icone: "servicos", papeis: PAPEIS },
  { href: "/profissionais", rotulo: "Profissionais", icone: "profissionais", papeis: PAPEIS },
  { href: "/salas", rotulo: "Salas", icone: "salas", papeis: PAPEIS },
  { href: "/configuracoes", rotulo: "Configurações", icone: "configuracoes", papeis: ["admin"] },
];

export function ehPapel(valor: unknown): valor is Papel {
  return typeof valor === "string" && (PAPEIS as readonly string[]).includes(valor);
}

/** Quem pode alterar cadastros mestres (serviços, profissionais, salas, clínica, usuários). */
export const PODE_ADMINISTRAR: readonly Papel[] = ["admin"];
/** Quem pode criar/editar clientes. */
export const PODE_EDITAR_CLIENTES: readonly Papel[] = ["admin", "atendente"];
