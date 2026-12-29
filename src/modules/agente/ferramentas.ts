import "server-only";
import { z } from "zod";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { ehDataValida, localParaDate, partesLocais, rotuloDia, somarDias } from "@/modules/agenda/tempo";
import { montarPedido } from "@/modules/alertas/utils";
import { listarConsultas, type ConsultaCliente } from "./prompt";

export type ContextoFerramentas = { clinicaId: string; clienteId: string; conversaId: string; fuso: string; podeAgendar: boolean; /** concluindo a resposta da equipe: ela decide horário e sinal */ equipe?: boolean; /** há horário aprovado pela equipe esperando o sim do cliente */ aprovados?: boolean };
export type Ferramenta = { name: string; description: string; input_schema: Record<string, unknown> };
export type ResultadoFerramenta = { texto: string; erro?: boolean; transferir?: string; /** texto só para quem é da equipe; o cliente não recebe nada */ paraEquipe?: string };

const data = z.string().refine(ehDataValida, "data deve ser AAAA-MM-DD");
const hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "hora deve ser HH:MM");

const esquemas = {
  consultar_horarios: z.object({ servico_id: z.uuid(), profissional_id: z.uuid().optional(), data_inicio: data, dias: z.number().int().min(1).max(14) }),
  propor_horario: z.object({ opcoes: z.array(z.object({ servico_id: z.uuid(), profissional_id: z.uuid(), data, hora, agendamento_id: z.uuid().optional() })).min(1).max(4) }),
  aceitar_horario: z.object({ opcao: z.number().int().min(1).max(4) }),
  cancelar_consulta: z.object({ agendamento_id: z.uuid() }),
  confirmar_consulta: z.object({ agendamento_id: z.uuid() }),
  registrar_nome: z.object({ nome: z.string().trim().min(2).max(80) }),
  transferir_para_equipe: z.object({ tratamento: z.string().optional(), descricao: z.string().trim().min(1), duvidas: z.string().optional() }),
  responder_equipe: z.object({ texto: z.string().trim().min(1).max(1500) }),
};
type Nome = keyof typeof esquemas;

const DESCRICOES: Record<Nome, string> = {
  consultar_horarios: "Lista os horários livres de um serviço a partir de uma data, por até 14 dias. Sem profissional_id, traz todos os profissionais do serviço.",
  propor_horario: "Registra o horário que a equipe informou ou aprovou, para você perguntar ao cliente se pode confirmar. Ainda não marca nada. Mais de uma opção só se a equipe deu mais de uma. agendamento_id: só quando for remarcar uma consulta que já existe.",
  aceitar_horario: "Marca (ou remarca) o horário aprovado pela equipe. Use só depois de o cliente aceitar claramente o horário apresentado a ele. opcao: o número na lista de horários aprovados.",
  cancelar_consulta: "Cancela uma consulta futura do cliente. Use só depois de ele confirmar que quer cancelar.",
  confirmar_consulta: "Confirma a presença do cliente em uma consulta que está aguardando confirmação.",
  registrar_nome: "Atualiza o nome do cliente no cadastro com o nome completo que ele informou nesta conversa.",
  transferir_para_equipe: "Avisa uma pessoa da equipe, que verá o histórico e responderá ao pedido. Avise o cliente na sua mensagem final. Só a equipe lê estes campos. tratamento: o serviço de interesse, se houver. descricao: o que o cliente precisa em até 120 caracteres; em pedido de agendamento, pergunte antes o dia e o horário que ele quer e coloque aqui. duvidas: o que ele perguntou e ficou sem resposta, em até 70 caracteres; omita se não houver.",
  responder_equipe: "Responde só à pessoa da equipe, quando ela fez uma pergunta ou falou com você em vez de dar uma resposta para o cliente. O cliente não recebe nada e o pedido continua aguardando. Encerra a sua vez.",
};
const DA_AGENDA: readonly Nome[] = ["consultar_horarios", "propor_horario", "cancelar_consulta", "confirmar_consulta"];
/** Ver horários vagos e propor: só ao tratar a resposta da equipe. Com o cliente, o assistente anota o pedido e, depois, o aceite do horário aprovado. */
const SO_COM_A_EQUIPE: readonly Nome[] = ["consultar_horarios", "propor_horario", "responder_equipe"];
const disponivel = (n: Nome, podeAgendar: boolean, equipe: boolean, aprovados: boolean) =>
  n === "aceitar_horario" ? aprovados && !equipe : (podeAgendar || !DA_AGENDA.includes(n)) && (equipe || !SO_COM_A_EQUIPE.includes(n));

/** Ordem fixa: a lista faz parte do trecho em cache. */
export function definirFerramentas(podeAgendar: boolean, equipe = false, aprovados = false): Ferramenta[] {
  return (Object.keys(esquemas) as Nome[])
    .filter((n) => disponivel(n, podeAgendar, equipe, aprovados))
    .map((n) => ({ name: n, description: DESCRICOES[n], input_schema: z.toJSONSchema(esquemas[n], { io: "input" }) as Record<string, unknown> }));
}

export async function consultasDoCliente(clinicaId: string, clienteId: string): Promise<ConsultaCliente[]> {
  const { data: linhas, error } = await criarClienteAdmin()
    .from("agendamentos")
    .select("id, inicio, status, servicos(nome), profissionais(nome)")
    .eq("clinica_id", clinicaId)
    .eq("cliente_id", clienteId)
    .in("status", ["pre_agendado", "confirmado"])
    .gt("inicio", new Date().toISOString())
    .order("inicio")
    .limit(10);
  if (error) throw new Error(error.message);
  return ((linhas ?? []) as unknown as { id: string; inicio: string; status: string; servicos: { nome: string } | null; profissionais: { nome: string } | null }[]).map((a) => ({
    id: a.id, inicio: a.inicio, status: a.status, servico: a.servicos?.nome ?? "Consulta", profissional: a.profissionais?.nome ?? "profissional",
  }));
}

/** Nomes de quem faz o serviço, só quando ninguém tem expediente cadastrado: a agenda parece livre, mas nunca há horário. */
async function profissionaisSemExpediente(clinicaId: string, servicoId: string, profissionalId?: string): Promise<string[]> {
  const { data: linhas, error } = await criarClienteAdmin()
    .from("servico_profissionais")
    .select("profissionais(id, nome, ativo, horarios_trabalho(id))")
    .eq("clinica_id", clinicaId)
    .eq("servico_id", servicoId);
  if (error) {
    console.error("[agente] expediente:", error.message.slice(0, 200));
    return [];
  }
  const atendem = ((linhas ?? []) as unknown as { profissionais: { id: string; nome: string; ativo: boolean; horarios_trabalho: unknown[] } | null }[]).flatMap(({ profissionais: p }) =>
    p?.ativo && (!profissionalId || p.id === profissionalId) ? [p] : [],
  );
  return atendem.every((p) => !p.horarios_trabalho.length) ? atendem.map((p) => p.nome) : [];
}

/** Agrupa os horários por dia e profissional, com no máximo 12 por grupo bem distribuídos. */
export function resumirHorarios(slots: { profissional: string; profissionalId: string; inicio: string }[], fuso: string): string {
  const grupos = new Map<string, string[]>();
  for (const s of slots) {
    const p = partesLocais(s.inicio, fuso);
    const chave = `${rotuloDia(p.data)} (${p.data}) · ${s.profissional} [profissional_id: ${s.profissionalId}]`;
    grupos.set(chave, [...(grupos.get(chave) ?? []), p.hhmm]);
  }
  const linhas = [...grupos].slice(0, 20).map(([k, hs]) => {
    const passo = Math.max(1, Math.ceil(hs.length / 12));
    return `${k}: ${hs.filter((_, i) => i % passo === 0).join(", ")}${passo > 1 ? ` (há outros entre ${hs[0]} e ${hs[hs.length - 1]})` : ""}`;
  });
  return linhas.join("\n");
}

export async function executarFerramenta(ctx: ContextoFerramentas, nome: string, entrada: unknown): Promise<ResultadoFerramenta> {
  if (!(nome in esquemas) || !disponivel(nome as Nome, ctx.podeAgendar, Boolean(ctx.equipe), Boolean(ctx.aprovados))) return { texto: "Ferramenta indisponível.", erro: true };
  const lido = esquemas[nome as Nome].safeParse(entrada);
  if (!lido.success) return { texto: `Dados inválidos: ${lido.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`, erro: true };
  const admin = criarClienteAdmin();

  /** Regras de negócio (P0001) vêm em português e ajudam o agente; outros erros não são expostos. */
  const rpc = async (fn: string, args: Record<string, unknown>): Promise<ResultadoFerramenta | null> => {
    const { error } = await admin.rpc(fn, { p_conversa: ctx.conversaId, ...args });
    if (!error) return null;
    if (error.code === "PGRST202") return { texto: "Falta uma atualização do banco de dados. Transfira para a equipe e comece a descricao com: \"Rode no Supabase o arquivo atualizar-0026-e-0027.sql\". Não fale disso ao cliente.", erro: true };
    return { texto: error.code === "P0001" ? error.message : "Não foi possível concluir agora. Transfira para a equipe.", erro: true };
  };
  const comConsultas = async (texto: string): Promise<ResultadoFerramenta> => ({
    texto: `${texto}\nPróximas consultas do cliente:\n${listarConsultas(await consultasDoCliente(ctx.clinicaId, ctx.clienteId), ctx.fuso)}`,
  });
  const instante = (d: string, h: string) => localParaDate(d, h, ctx.fuso).toISOString();

  switch (nome as Nome) {
    case "consultar_horarios": {
      const e = lido.data as z.infer<typeof esquemas.consultar_horarios>;
      const { data: slots, error } = await admin.rpc("agenda_horarios", {
        p_clinica: ctx.clinicaId, p_servico: e.servico_id, p_profissional: e.profissional_id ?? null, p_de: e.data_inicio, p_ate: somarDias(e.data_inicio, e.dias - 1), p_limite: 500,
      });
      if (error) return { texto: "Não foi possível consultar a agenda agora.", erro: true };
      const lista = (slots ?? []) as { prof_id: string; slot_inicio: string }[];
      if (!lista.length) {
        const semExpediente = await profissionaisSemExpediente(ctx.clinicaId, e.servico_id, e.profissional_id);
        if (semExpediente.length) return { texto: `Falta cadastrar o horário de trabalho de ${semExpediente.join(", ")} no sistema; outras datas não vão adiantar. Transfira para a equipe e comece a descricao com: "Cadastre o horário de trabalho de ${semExpediente.join(", ")}". Não fale disso ao cliente.` };
        return { texto: "Nenhum horário livre nesse período. Tente outras datas." };
      }
      const { data: profs } = await admin.from("profissionais").select("id, nome").eq("clinica_id", ctx.clinicaId);
      const nomes = new Map((profs ?? []).map((p) => [p.id as string, p.nome as string]));
      return { texto: resumirHorarios(lista.map((s) => ({ profissional: nomes.get(s.prof_id) ?? "Profissional", profissionalId: s.prof_id, inicio: s.slot_inicio })), ctx.fuso) };
    }
    case "propor_horario": {
      const e = lido.data as z.infer<typeof esquemas.propor_horario>;
      const opcoes = e.opcoes.map(({ data: d, hora: h, ...o }) => ({ ...o, inicio: instante(d, h) }));
      return (await rpc("horarios_aprovar", { p_opcoes: opcoes })) ?? { texto: "Horário registrado, ainda NÃO marcado. Escreva agora ao cliente: passe o dia, a hora e o profissional, repasse o que mais a equipe respondeu e pergunte se pode confirmar o agendamento." };
    }
    case "aceitar_horario": {
      const e = lido.data as z.infer<typeof esquemas.aceitar_horario>;
      return (await rpc("horario_aceitar", { p_opcao: e.opcao })) ?? comConsultas("Agendamento confirmado.");
    }
    case "cancelar_consulta":
    case "confirmar_consulta": {
      const e = lido.data as z.infer<typeof esquemas.cancelar_consulta>;
      if (ctx.equipe && nome === "confirmar_consulta") return (await rpc("equipe_confirmar", { p_agendamento: e.agendamento_id })) ?? comConsultas("Consulta confirmada.");
      const status = nome === "cancelar_consulta" ? "cancelado" : "confirmado";
      return (await rpc("agente_mudar_status", { p_agendamento: e.agendamento_id, p_status: status })) ?? comConsultas(status === "cancelado" ? "Consulta cancelada." : "Presença confirmada.");
    }
    case "registrar_nome": {
      const e = lido.data as z.infer<typeof esquemas.registrar_nome>;
      // só leads: o nome de um cliente já conferido pela equipe não muda por conversa
      const { data: ok, error } = await admin.from("clientes").update({ nome: e.nome }).eq("id", ctx.clienteId).eq("clinica_id", ctx.clinicaId).eq("status", "lead").is("anonimizado_em", null).select("id");
      if (error) return { texto: "Não foi possível registrar o nome.", erro: true };
      return { texto: ok?.length ? "Nome registrado." : "Cadastro já conferido pela equipe; o nome não foi alterado." };
    }
    case "responder_equipe": {
      const e = lido.data as z.infer<typeof esquemas.responder_equipe>;
      return { texto: "Enviado à equipe.", paraEquipe: e.texto };
    }
    case "transferir_para_equipe": {
      const e = lido.data as z.infer<typeof esquemas.transferir_para_equipe>;
      return { texto: "Transferência registrada. Escreva agora a mensagem final avisando o cliente que a equipe vai continuar o atendimento. Se for pedido de agendamento, diga que recebeu o pedido, repita o dia e o horário e avise que vai confirmar com a equipe técnica e retorna em seguida por aqui. Não diga que a equipe já foi avisada nem que está marcado.", transferir: montarPedido(e) };
    }
  }
}
