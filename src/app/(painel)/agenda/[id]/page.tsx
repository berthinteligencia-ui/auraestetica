import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { formatarBRL } from "@/lib/formatos/dinheiro";
import { formatarTelefone } from "@/lib/formatos/telefone";
import { criarClienteServidor } from "@/lib/supabase/server";
import { mudarStatusAgendamento, remarcarAgendamento } from "@/modules/agenda/actions";
import { ROTULO_STATUS_AG, type StatusAgendamento } from "@/modules/agenda/schema";
import { partesLocais, rotuloDia } from "@/modules/agenda/tempo";
import { AcoesStatus, FormRemarcar } from "./acoes-agendamento";

export const metadata = { title: "Agendamento" };

type Detalhe = {
  id: string;
  inicio: string;
  fim: string;
  status: StatusAgendamento;
  origem: string;
  encaixe: boolean;
  preco_centavos: number;
  observacoes: string | null;
  remarcacoes: number;
  expira_em: string | null;
  motivo_cancelamento: string | null;
  confirmado_em: string | null;
  iniciado_em: string | null;
  concluido_em: string | null;
  cancelado_em: string | null;
  cliente_id: string;
  profissional_id: string;
  servico_id: string;
  sala_id: string | null;
  clientes: { nome: string; telefone_e164: string } | null;
  servicos: { nome: string; duracao_min: number; exige_sinal: boolean } | null;
  profissionais: { nome: string; usuario_id: string | null } | null;
  salas: { nome: string } | null;
};

export default async function AgendamentoPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ salvo?: string }>;
}) {
  const perfil = await exigirPerfil();
  const { id } = await params;
  const { salvo } = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();

  const supabase = await criarClienteServidor();
  const { data } = await supabase
    .from("agendamentos")
    .select("*, clientes(nome, telefone_e164), servicos(nome, duracao_min, exige_sinal), profissionais(nome, usuario_id), salas(nome)")
    .eq("id", id)
    .maybeSingle();
  if (!data) notFound();
  const ag = data as unknown as Detalhe;

  const tz = perfil.fusoHorario;
  const ini = partesLocais(ag.inicio, tz);
  const fim = partesLocais(ag.fim, tz);
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: tz });

  const staff = PODE_EDITAR_CLIENTES.includes(perfil.papel);
  const ehMeu = perfil.papel === "profissional" && ag.profissionais?.usuario_id === perfil.id;
  const permitidos: StatusAgendamento[] = staff
    ? ["confirmado", "em_atendimento", "concluido", "faltou", "cancelado"]
    : ehMeu
      ? ["em_atendimento", "concluido", "faltou"]
      : [];
  const remarcavel = staff && (ag.status === "pre_agendado" || ag.status === "confirmado");

  const [profsR, salasR, cfgR] = remarcavel
    ? await Promise.all([
        supabase.from("profissionais").select("id, nome").eq("ativo", true).order("nome"),
        supabase.from("salas").select("id, nome").eq("ativa", true).order("nome"),
        supabase.from("config_agenda").select("limite_remarcacoes").eq("clinica_id", perfil.clinicaId).maybeSingle(),
      ])
    : [null, null, null];
  const limite = (cfgR?.data?.limite_remarcacoes as number | undefined) ?? 2;

  return (
    <>
      <CabecalhoPagina
        titulo={`${ag.servicos?.nome ?? "Agendamento"}`}
        descricao={`${rotuloDia(ini.data)} · ${ini.hhmm}–${fim.hhmm}`}
        acoes={<Badge>{ROTULO_STATUS_AG[ag.status]}</Badge>}
      />
      <AvisoSalvo mostrar={salvo === "1"} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Detalhes</CardTitle></CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Cliente</dt><dd>{staff || ehMeu ? <Link href={`/clientes/${ag.cliente_id}`} className="font-medium hover:underline">{ag.clientes?.nome}</Link> : ag.clientes?.nome}</dd></div>
              <div><dt className="text-muted-foreground">Telefone</dt><dd>{ag.clientes ? formatarTelefone(ag.clientes.telefone_e164) : "—"}</dd></div>
              <div><dt className="text-muted-foreground">Profissional</dt><dd>{ag.profissionais?.nome}</dd></div>
              <div><dt className="text-muted-foreground">Sala</dt><dd>{ag.salas?.nome ?? "—"}</dd></div>
              <div><dt className="text-muted-foreground">Valor</dt><dd>{formatarBRL(ag.preco_centavos)}{ag.servicos?.exige_sinal ? " · exige sinal" : ""}</dd></div>
              <div><dt className="text-muted-foreground">Origem</dt><dd className="capitalize">{ag.origem}{ag.encaixe ? " · encaixe" : ""}</dd></div>
              <div><dt className="text-muted-foreground">Remarcações</dt><dd>{ag.remarcacoes}</dd></div>
              {ag.expira_em && <div><dt className="text-muted-foreground">Sinal expira em</dt><dd>{fmt.format(new Date(ag.expira_em))}</dd></div>}
              {ag.motivo_cancelamento && <div className="sm:col-span-2"><dt className="text-muted-foreground">Motivo do cancelamento</dt><dd>{ag.motivo_cancelamento === "sinal_expirado" ? "Sinal não pago a tempo" : ag.motivo_cancelamento}</dd></div>}
              {ag.observacoes && <div className="sm:col-span-2"><dt className="text-muted-foreground">Observações</dt><dd className="whitespace-pre-wrap">{ag.observacoes}</dd></div>}
            </dl>
            <ul className="mt-4 space-y-0.5 border-t pt-3 text-xs text-muted-foreground">
              {ag.confirmado_em && <li>Confirmado em {fmt.format(new Date(ag.confirmado_em))}</li>}
              {ag.iniciado_em && <li>Atendimento iniciado em {fmt.format(new Date(ag.iniciado_em))}</li>}
              {ag.concluido_em && <li>Concluído em {fmt.format(new Date(ag.concluido_em))}</li>}
              {ag.cancelado_em && <li>Cancelado em {fmt.format(new Date(ag.cancelado_em))}</li>}
            </ul>
          </CardContent>
        </Card>

        <div className="space-y-6">
          {permitidos.length > 0 && (
            <Card>
              <CardHeader><CardTitle>Ações</CardTitle></CardHeader>
              <CardContent><AcoesStatus acao={mudarStatusAgendamento.bind(null, id)} status={ag.status} permitidos={permitidos} /></CardContent>
            </Card>
          )}
          {remarcavel && profsR?.data && salasR?.data && (
            <Card>
              <CardHeader><CardTitle>Remarcar</CardTitle></CardHeader>
              <CardContent>
                <FormRemarcar
                  acao={remarcarAgendamento.bind(null, id)}
                  data={ini.data}
                  hora={ini.hhmm}
                  profissionalId={ag.profissional_id}
                  salaId=""
                  profissionais={profsR.data}
                  salas={salasR.data}
                  restantes={Math.max(0, limite - ag.remarcacoes)}
                />
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      <p className="mt-6 text-xs text-muted-foreground"><Link href={`/agenda?data=${ini.data}`} className="hover:underline">← Voltar para a agenda</Link></p>
    </>
  );
}
