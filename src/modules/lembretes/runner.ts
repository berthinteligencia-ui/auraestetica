import "server-only";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { enviarTexto } from "@/modules/whatsapp/conexao";
import { MODELO_PADRAO, formatarDataHora, formatarEndereco, renderizarModelo } from "./utils";

type Reservado = {
  id: string;
  clinica_id: string;
  tipo: "lembrete" | "pesquisa";
  agendamento_id: string;
  telefone: string;
  nome_cliente: string;
  servico: string;
  profissional: string;
  inicio: string;
  fuso: string;
  endereco: unknown;
  orientacoes: string | null;
  corpo: string | null;
};

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Envia os lembretes devidos. A reserva no banco é AT-MOST-ONCE: depois de reservado, um job
 * nunca volta sozinho para a fila — se o envio falhar (ou o processo cair), ele aparece como
 * "falhou" no painel e a recepção decide se reenvia. Evita lembrete duplicado.
 */
export async function processarLembretes(limite = 15): Promise<{ reservados: number; enviados: number; falhas: number }> {
  const admin = criarClienteAdmin();
  const { data, error } = await admin.rpc("lembretes_reservar", { p_limite: limite });
  if (error) throw new Error(`lembretes_reservar: ${error.message}`);
  const itens = (data ?? []) as Reservado[];

  let enviados = 0;
  let falhas = 0;
  for (const [i, it] of itens.entries()) {
    const marcar = (ok: boolean, erro?: string, mensagemId?: string | null) =>
      admin.rpc("lembretes_marcar", { p_id: it.id, p_ok: ok, p_erro: erro ?? null, p_mensagem_id: mensagemId ?? null });
    try {
      const quando = formatarDataHora(it.inicio, it.fuso);
      const texto = renderizarModelo(it.corpo ?? MODELO_PADRAO[it.tipo], {
        nome_cliente: it.nome_cliente.split(" ")[0],
        servico: it.servico,
        profissional: it.profissional,
        data: quando.data,
        hora: quando.hora,
        endereco: formatarEndereco(it.endereco),
        orientacoes_preparo: it.orientacoes,
        link_pagamento: "", // módulo financeiro ainda não existe
      });
      const mensagemId = await enviarTexto(it.clinica_id, it.telefone, texto);
      await marcar(true, undefined, mensagemId);
      enviados += 1;
    } catch (e) {
      // sem detalhes do cliente no erro guardado
      await marcar(false, e instanceof Error ? e.message : "falha no envio");
      falhas += 1;
    }
    if (i < itens.length - 1) await dormir(1200); // ritmo humano: reduz risco de bloqueio do número
  }
  return { reservados: itens.length, enviados, falhas };
}
