import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarPlus, Download, MessagesSquare } from "lucide-react";
import { z } from "zod";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_ADMINISTRAR, PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { decifrar } from "@/lib/crypto/aesgcm";
import { formatarCpf, mascararCpf } from "@/lib/formatos/cpf";
import { formatarTelefone } from "@/lib/formatos/telefone";
import { criarClienteServidor } from "@/lib/supabase/server";
import { adicionarNota, anonimizarCliente, atualizarCliente, registrarConsentimento } from "@/modules/clientes/actions";
import { abrirConversa } from "@/modules/conversas/actions";
import { COR_STATUS_AG, ROTULO_STATUS_AG, type StatusAgendamento } from "@/modules/agenda/schema";
import { ROTULO_CONSENTIMENTO, ROTULO_STATUS, TIPOS_CONSENTIMENTO } from "@/modules/clientes/schema";
import { FormCliente } from "../form-cliente";
import { FormAnonimizar, FormConsentimento, FormNota } from "./acoes-ficha";

export const metadata = { title: "Ficha do cliente" };

const PODE_VER_CPF = ["admin", "atendente", "financeiro"];

function tentarDecifrar(valor: string | null): string | null {
  if (!valor) return null;
  try {
    return decifrar(valor);
  } catch {
    return null;
  }
}

export default async function FichaClientePage({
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
  const [cli, tagsTodas, tagsCli, consent, notas, ags] = await Promise.all([
    supabase.from("clientes").select("*").eq("id", id).maybeSingle(),
    supabase.from("tags").select("id, nome").order("nome"),
    supabase.from("cliente_tags").select("tag_id").eq("cliente_id", id),
    supabase.from("consentimentos").select("id, tipo, concedido, canal, versao_termo, created_at").eq("cliente_id", id).order("created_at", { ascending: false }),
    supabase.from("cliente_notas").select("id, autor_tipo, autor_id, texto_cifrado, created_at").eq("cliente_id", id).order("created_at", { ascending: false }),
    supabase.from("agendamentos").select("id, inicio, status, servicos(nome), profissionais(nome)").eq("cliente_id", id).order("inicio", { ascending: false }).limit(10),
  ]);
  const cliente = cli.data;
  if (!cliente) notFound();

  // Trilha LGPD: toda abertura de ficha fica registrada
  await supabase.rpc("registrar_evento", { p_acao: "LEITURA", p_tabela: "clientes", p_registro_id: id });

  const podeEditar = PODE_EDITAR_CLIENTES.includes(perfil.papel) && !cliente.anonimizado_em;
  const cpfClaro = PODE_VER_CPF.includes(perfil.papel) ? tentarDecifrar(cliente.cpf_cifrado) : null;
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });

  const agendamentos = (ags.data ?? []) as unknown as { id: string; inicio: string; status: StatusAgendamento; servicos: { nome: string } | null; profissionais: { nome: string } | null }[];

  // Estado atual de cada consentimento = o mais recente do tipo
  const consentimentos = (consent.data ?? []) as { id: string; tipo: keyof typeof ROTULO_CONSENTIMENTO; concedido: boolean; canal: string; versao_termo: string; created_at: string }[];
  const atual = new Map(consentimentos.map((c) => [c.tipo, c] as const).reverse());

  const autores = new Map<string, string>();
  const idsAutores = [...new Set((notas.data ?? []).map((n: { autor_id: string | null }) => n.autor_id).filter(Boolean))] as string[];
  if (idsAutores.length) {
    const { data } = await supabase.from("usuarios").select("id, nome").in("id", idsAutores);
    (data ?? []).forEach((u: { id: string; nome: string }) => autores.set(u.id, u.nome));
  }

  return (
    <>
      <CabecalhoPagina
        titulo={cliente.nome}
        descricao={`${formatarTelefone(cliente.telefone_e164)} · ${ROTULO_STATUS[cliente.status as keyof typeof ROTULO_STATUS] ?? cliente.status}`}
        acoes={
          PODE_EDITAR_CLIENTES.includes(perfil.papel) && !cliente.anonimizado_em && (
            <>
              <Link href={`/agenda/novo?cliente=${id}`} className={buttonVariants()}>
                <CalendarPlus /> Agendar
              </Link>
              <form action={abrirConversa.bind(null, id)}>
                <Button type="submit" variant="outline"><MessagesSquare /> Conversar</Button>
              </form>
              <a href={`/clientes/${id}/exportar`} className={buttonVariants({ variant: "outline" })}>
                <Download /> Exportar dados (LGPD)
              </a>
            </>
          )
        }
      />
      <AvisoSalvo mostrar={salvo === "1"} />
      {cliente.anonimizado_em && (
        <p className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm">
          Este cliente foi anonimizado em {fmt.format(new Date(cliente.anonimizado_em))} a pedido do titular. Os dados pessoais foram removidos.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Dados cadastrais</CardTitle></CardHeader>
            <CardContent>
              {podeEditar ? (
                <FormCliente
                  acao={atualizarCliente.bind(null, id)}
                  cliente={{
                    nome: cliente.nome,
                    telefone: cliente.telefone_e164,
                    email: cliente.email ?? "",
                    cpf: cpfClaro ? formatarCpf(cpfClaro) : "",
                    data_nascimento: cliente.data_nascimento ?? "",
                    origem: cliente.origem ?? "",
                    status: cliente.status,
                  }}
                  tags={tagsTodas.data ?? []}
                  tagsSelecionadas={(tagsCli.data ?? []).map((t: { tag_id: string }) => t.tag_id)}
                />
              ) : (
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div><dt className="text-muted-foreground">E-mail</dt><dd>{cliente.email ?? "—"}</dd></div>
                  <div><dt className="text-muted-foreground">CPF</dt><dd>{cpfClaro ? formatarCpf(cpfClaro) : cliente.cpf_cifrado ? mascararCpf("") : "—"}</dd></div>
                  <div><dt className="text-muted-foreground">Nascimento</dt><dd>{cliente.data_nascimento ?? "—"}</dd></div>
                  <div><dt className="text-muted-foreground">Origem</dt><dd>{cliente.origem ?? "—"}</dd></div>
                </dl>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Agendamentos</CardTitle><CardDescription>Os 10 mais recentes.</CardDescription></CardHeader>
            <CardContent>
              {agendamentos.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum agendamento.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {agendamentos.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <Link href={`/agenda/${a.id}`} className="hover:underline">
                        {fmt.format(new Date(a.inicio))} · {a.servicos?.nome}
                        <span className="text-muted-foreground"> com {a.profissionais?.nome}</span>
                      </Link>
                      <Badge variant="outline" className={COR_STATUS_AG[a.status]}>{ROTULO_STATUS_AG[a.status]}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Notas internas</CardTitle>
              <CardDescription>Histórico de observações da equipe (cifrado).</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {!cliente.anonimizado_em && perfil.papel !== "financeiro" && <FormNota acao={adicionarNota.bind(null, id)} />}
              <ul className="space-y-3">
                {(notas.data ?? []).map((n: { id: string; autor_tipo: string; autor_id: string | null; texto_cifrado: string; created_at: string }) => (
                  <li key={n.id} className="rounded-lg border p-3 text-sm">
                    <p className="whitespace-pre-wrap">{tentarDecifrar(n.texto_cifrado) ?? "[não foi possível decifrar esta nota]"}</p>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {n.autor_tipo === "usuario" ? (n.autor_id && autores.get(n.autor_id)) || "Usuário" : n.autor_tipo === "agente" ? "Agente de IA" : "Sistema"} · {fmt.format(new Date(n.created_at))}
                    </p>
                  </li>
                ))}
                {(notas.data ?? []).length === 0 && <li className="text-sm text-muted-foreground">Nenhuma nota.</li>}
              </ul>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Consentimentos LGPD</CardTitle>
              <CardDescription>Estado atual e histórico com data e hora.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ul className="space-y-2 text-sm">
                {TIPOS_CONSENTIMENTO.map((t) => {
                  const c = atual.get(t);
                  return (
                    <li key={t} className="flex items-center justify-between gap-2">
                      <span>{ROTULO_CONSENTIMENTO[t]}</span>
                      <Badge variant={c?.concedido ? "default" : "secondary"}>{c ? (c.concedido ? "Concedido" : "Revogado") : "Sem registro"}</Badge>
                    </li>
                  );
                })}
              </ul>
              {podeEditar && <FormConsentimento acao={registrarConsentimento.bind(null, id)} />}
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">Histórico ({consentimentos.length})</summary>
                <ul className="mt-2 space-y-1">
                  {consentimentos.map((c) => (
                    <li key={c.id}>{fmt.format(new Date(c.created_at))} — {ROTULO_CONSENTIMENTO[c.tipo]}: {c.concedido ? "concedido" : "revogado"} ({c.canal}, termo {c.versao_termo})</li>
                  ))}
                </ul>
              </details>
            </CardContent>
          </Card>

          {PODE_ADMINISTRAR.includes(perfil.papel) && !cliente.anonimizado_em && (
            <Card className="border-destructive/40">
              <CardHeader>
                <CardTitle className="text-destructive">Direito de exclusão (LGPD)</CardTitle>
                <CardDescription>Remove nome, contatos, CPF, nascimento e notas. Não pode ser desfeito. Consentimentos são mantidos como prova legal.</CardDescription>
              </CardHeader>
              <CardContent><FormAnonimizar acao={anonimizarCliente.bind(null, id)} /></CardContent>
            </Card>
          )}
        </div>
      </div>
      <p className="mt-6 text-xs text-muted-foreground"><Link href="/clientes" className="hover:underline">← Voltar para clientes</Link></p>
    </>
  );
}
