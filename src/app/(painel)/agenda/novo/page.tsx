import Link from "next/link";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Selecao } from "@/components/forms/campos";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { formatarBRL } from "@/lib/formatos/dinheiro";
import { criarClienteServidor } from "@/lib/supabase/server";
import { ehDataValida, hojeLocal, partesLocais, rotuloDia, somarDias } from "@/modules/agenda/tempo";
import { FormAgendamento } from "./form-agendamento";

export const metadata = { title: "Novo agendamento" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

export default async function NovoAgendamentoPage({
  searchParams,
}: {
  searchParams: Promise<{ cliente?: string; servico?: string; profissional?: string; data?: string; hora?: string; sala?: string }>;
}) {
  const perfil = await exigirPerfil(PODE_EDITAR_CLIENTES);
  const sp = await searchParams;
  const tz = perfil.fusoHorario;
  const data = ehDataValida(sp.data) ? sp.data : hojeLocal(tz);
  const hora = sp.hora && HORA.test(sp.hora) ? sp.hora : "";
  const servicoId = sp.servico && UUID.test(sp.servico) ? sp.servico : "";
  const profId = sp.profissional && UUID.test(sp.profissional) ? sp.profissional : "";
  const salaId = sp.sala && UUID.test(sp.sala) ? sp.sala : "";
  const clienteParam = sp.cliente && UUID.test(sp.cliente) ? sp.cliente : null;

  const supabase = await criarClienteServidor();
  const [servicosR, profsR, salasR, clienteR] = await Promise.all([
    supabase.from("servicos").select("id, nome, duracao_min, preco_centavos").eq("ativo", true).order("nome"),
    supabase.from("profissionais").select("id, nome").eq("ativo", true).order("nome"),
    supabase.from("salas").select("id, nome").eq("ativa", true).order("nome"),
    clienteParam ? supabase.from("clientes").select("id, nome").eq("id", clienteParam).is("anonimizado_em", null).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const servicos = (servicosR.data ?? []) as { id: string; nome: string; duracao_min: number; preco_centavos: number }[];
  const profs = (profsR.data ?? []) as { id: string; nome: string }[];
  const salas = (salasR.data ?? []) as { id: string; nome: string }[];
  const cliente = clienteR.data as { id: string; nome: string } | null;
  const servico = servicos.find((s) => s.id === servicoId);
  const nomeProf = (id: string) => profs.find((p) => p.id === id)?.nome ?? "—";

  // horários livres (mesma regra usada na validação ao agendar)
  let livres: { profissional_id: string; inicio: string }[] = [];
  let erroBusca: string | null = null;
  if (servico && !hora) {
    const { data: r, error } = await supabase.rpc("horarios_disponiveis", {
      p_servico: servico.id,
      p_profissional: profId || null,
      p_de: data,
      p_ate: somarDias(data, 6),
      p_limite: 120,
    });
    if (error) erroBusca = "Não foi possível consultar os horários.";
    livres = (r ?? []) as { profissional_id: string; inicio: string }[];
  }
  const porDia = new Map<string, { hhmm: string; prof: string }[]>();
  for (const l of livres) {
    const p = partesLocais(l.inicio, tz);
    porDia.set(p.data, [...(porDia.get(p.data) ?? []), { hhmm: p.hhmm, prof: l.profissional_id }]);
  }

  const link = (extra: Record<string, string>) => {
    const p = new URLSearchParams();
    if (cliente) p.set("cliente", cliente.id);
    if (servico) p.set("servico", servico.id);
    if (salaId) p.set("sala", salaId);
    p.set("data", data);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return `/agenda/novo?${p}`;
  };

  const pronto = servico && profId && hora;

  return (
    <>
      <CabecalhoPagina titulo="Novo agendamento" descricao={cliente ? `Cliente: ${cliente.nome}` : "Escolha o serviço, o profissional e o horário."} />

      <form method="get" className="mb-6 grid max-w-3xl gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
        {cliente && <input type="hidden" name="cliente" value={cliente.id} />}
        {salaId && <input type="hidden" name="sala" value={salaId} />}
        <Selecao name="servico" label="Serviço" defaultValue={servicoId} required>
          <option value="" disabled>Selecione…</option>
          {servicos.map((s) => <option key={s.id} value={s.id}>{s.nome} · {s.duracao_min} min · {formatarBRL(s.preco_centavos)}</option>)}
        </Selecao>
        <Selecao name="profissional" label="Profissional" defaultValue={profId}>
          <option value="">Qualquer</option>
          {profs.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
        </Selecao>
        <div className="space-y-1.5">
          <Label htmlFor="data">A partir de</Label>
          <Input id="data" name="data" type="date" defaultValue={data} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="hora">Hora (se já souber)</Label>
          <Input id="hora" name="hora" type="time" defaultValue={hora} />
        </div>
        <Button type="submit" variant="secondary" className="sm:col-span-2 lg:col-span-4 lg:w-fit">Ver horários livres</Button>
      </form>

      {servico && !hora && (
        <section aria-label="Horários livres" className="mb-6 max-w-3xl space-y-4">
          <h2 className="text-base font-semibold">Horários livres — {servico.nome}</h2>
          {erroBusca && <p className="text-sm text-destructive">{erroBusca}</p>}
          {!erroBusca && porDia.size === 0 && (
            <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
              Nenhum horário livre nos próximos 7 dias a partir de {rotuloDia(data)}. Tente outra data, outro profissional, ou{" "}
              <Link href="/agenda/espera" className="underline">coloque o cliente na lista de espera</Link>.
              Verifique também se o profissional tem expediente cadastrado e está habilitado neste serviço.
            </p>
          )}
          {[...porDia.entries()].map(([dia, slots]) => (
            <div key={dia}>
              <h3 className="mb-1.5 text-sm font-medium capitalize">{rotuloDia(dia)}</h3>
              <ul className="flex flex-wrap gap-1.5">
                {slots.map((s) => (
                  <li key={`${s.hhmm}-${s.prof}`}>
                    <Link href={link({ data: dia, hora: s.hhmm, profissional: s.prof })} className="inline-flex flex-col items-center rounded-md border px-2.5 py-1 text-sm hover:bg-primary hover:text-primary-foreground">
                      <span className="font-medium">{s.hhmm}</span>
                      {!profId && <span className="text-[10px] opacity-70">{nomeProf(s.prof).split(" ").slice(0, 2).join(" ")}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {servico && hora && !profId && <p className="mb-4 text-sm text-destructive">Escolha o profissional para esse horário.</p>}

      {pronto && (
        <FormAgendamento
          clienteId={cliente?.id ?? null}
          clienteNome={cliente?.nome ?? null}
          servicoId={servico.id}
          profissionalId={profId}
          data={data}
          hora={hora}
          salaId={salaId}
          salas={salas}
          resumo={`${servico.nome} com ${nomeProf(profId)} — ${rotuloDia(data)} às ${hora}`}
        />
      )}
    </>
  );
}
