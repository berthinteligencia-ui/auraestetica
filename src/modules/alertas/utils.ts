/** Avisos para a equipe: tipos e texto (sem I/O, também usado no navegador). */
import { formatarTelefone } from "@/lib/formatos/telefone";
import { formatarDataHora } from "@/modules/lembretes/utils";

export const EVENTOS = ["agendamento", "cancelamento", "remarcacao", "atendimento"] as const;
export type Evento = (typeof EVENTOS)[number];
export const ROTULO_EVENTO: Record<Evento, string> = {
  agendamento: "Agendamentos e confirmações",
  cancelamento: "Cancelamentos",
  remarcacao: "Remarcações",
  atendimento: "Cliente esperando a equipe",
};
export type NumeroAlerta = { id: string; nome: string; telefone: string; eventos: Evento[] };

export type Aviso = {
  tipo: Evento | "confirmacao";
  cliente: string | null;
  cliente_telefone: string | null;
  servico: string | null;
  profissional: string | null;
  inicio: string | null;
  situacao: string | null;
  motivo: string | null;
  fuso: string;
};

const TITULO: Record<Aviso["tipo"], string> = {
  agendamento: "📅 *Novo agendamento*",
  confirmacao: "✅ *Agendamento confirmado*",
  cancelamento: "❌ *Agendamento cancelado*",
  remarcacao: "🔁 *Agendamento remarcado*",
  atendimento: "🙋 *Cliente esperando a equipe*",
};
const MOTIVOS: Record<string, string> = { cancelado_pelo_cliente: "o cliente cancelou", sinal_expirado: "o prazo do sinal venceu" };

/** Pedido que o assistente passa para a equipe. Cabe no limite de 300 caracteres do banco. */
export function montarPedido(p: { tratamento?: string; descricao: string; duvidas?: string }): string {
  const linha = (rotulo: string, valor: string | undefined, max: number) => (valor?.trim() ? `${rotulo}: ${valor.replace(/\s+/g, " ").trim().slice(0, max)}` : null);
  return [linha("Tratamento", p.tratamento, 60), linha("Descrição", p.descricao, 125), linha("Dúvidas", p.duvidas, 75)].filter(Boolean).join("\n");
}

export function textoDoAviso(a: Aviso): string {
  const quando = a.inicio ? formatarDataHora(a.inicio, a.fuso) : null;
  const espera = a.tipo === "atendimento";
  const pedido = a.motivo && (/^(Tratamento|Descrição): /.test(a.motivo) ? a.motivo.replace(/^(Tratamento|Descrição|Dúvidas): /gm, "*$1:* ") : `*Descrição:* ${a.motivo}`);
  return [
    `${TITULO[a.tipo]}\n`,
    a.cliente && `*Nome:* ${a.cliente}`,
    a.cliente_telefone && `*Telefone:* ${formatarTelefone(a.cliente_telefone)}`,
    a.servico && `*Tratamento:* ${a.servico}`,
    a.servico && a.profissional && `*Profissional:* ${a.profissional}`,
    quando && `*Quando:* ${quando.data}, ${quando.hora}`,
    a.tipo === "agendamento" && `*Situação:* ${a.situacao === "confirmado" ? "confirmado" : "aguardando confirmação"}`,
    a.tipo === "cancelamento" && a.motivo && `*Motivo:* ${MOTIVOS[a.motivo] ?? a.motivo}`,
    espera && (pedido || "*Descrição:* pergunte por aqui ou veja a conversa no sistema."),
    // o assistente falhou ao repassar: pedir outra resposta por aqui levaria à mesma falha
    espera && !a.motivo?.startsWith("Sua resposta chegou") ? /^Tratamento: /.test(a.motivo ?? "") ? "\n👉 _Este horário está vago? Responda *confirmado*, ou informe outro dia e horário. Eu passo ao cliente e marco quando ele aceitar. Se tiver dúvida sobre o pedido, pergunte por aqui._" : "\n👉 _Responda esta mensagem: *confirmado* para o horário pedido, ou o dia e horário certos. Eu passo ao cliente e marco quando ele aceitar. Se tiver dúvida sobre o pedido, pergunte por aqui._" : "\n_Aviso automático do sistema._",
  ]
    .filter(Boolean)
    .join("\n");
}
