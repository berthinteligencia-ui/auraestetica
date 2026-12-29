-- =====================================================================
-- 0023 · Avisos do sistema para os WhatsApps da equipe
-- =====================================================================
-- Os gatilhos enfileiram o aviso, venha a mudança da tela, do assistente ou do
-- próprio cliente. A fila guarda só os ids; o texto é montado na hora do envio.
-- Tudo é do servidor: o navegador não acessa (RLS sem políticas, sem grants).
-- =====================================================================

create table public.alerta_numeros (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references public.clinicas(id) on delete cascade,
  nome          text not null check (length(nome) between 1 and 60),
  telefone_e164 text not null check (telefone_e164 ~ '^\+[0-9]{8,15}$'),
  eventos       text[] not null check (eventos <@ array['agendamento','cancelamento','remarcacao','atendimento']::text[]),
  created_at    timestamptz not null default now(),
  unique (clinica_id, telefone_e164)
);

create table public.alertas (
  id              uuid primary key default gen_random_uuid(),
  clinica_id      uuid not null references public.clinicas(id) on delete cascade,
  numero_id       uuid not null references public.alerta_numeros(id) on delete cascade,
  tipo            text not null check (tipo in ('agendamento','confirmacao','cancelamento','remarcacao','atendimento')),
  agendamento_id  uuid references public.agendamentos(id) on delete cascade,
  conversa_id     uuid references public.conversas(id) on delete cascade,
  status          text not null default 'pendente' check (status in ('pendente','enviando','enviado','falhou')),
  erro            text,
  created_at      timestamptz not null default now()
);
create index alertas_pendentes_idx on public.alertas (created_at) where status = 'pendente';

alter table public.alerta_numeros enable row level security;
alter table public.alertas enable row level security;
revoke all on public.alerta_numeros, public.alertas from anon, authenticated;

create or replace function public.alertas_enfileirar(p_clinica uuid, p_evento text, p_tipo text, p_agendamento uuid, p_conversa uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.alertas (clinica_id, numero_id, tipo, agendamento_id, conversa_id)
    select p_clinica, n.id, p_tipo, p_agendamento, p_conversa
      from public.alerta_numeros n where n.clinica_id = p_clinica and p_evento = any (n.eventos)
$$;

create or replace function public.alertas_de_agendamento()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.inicio < now() then return null; end if; -- acerto de agenda passada não avisa
  if tg_op = 'INSERT' then
    if new.status in ('pre_agendado','confirmado') then
      perform public.alertas_enfileirar(new.clinica_id, 'agendamento', 'agendamento', new.id, null);
    end if;
  elsif new.status = 'cancelado' and old.status <> 'cancelado' then
    perform public.alertas_enfileirar(new.clinica_id, 'cancelamento', 'cancelamento', new.id, null);
  elsif new.status = 'confirmado' and old.status = 'pre_agendado' then
    perform public.alertas_enfileirar(new.clinica_id, 'agendamento', 'confirmacao', new.id, null);
  elsif new.inicio <> old.inicio and new.status in ('pre_agendado','confirmado') then
    perform public.alertas_enfileirar(new.clinica_id, 'remarcacao', 'remarcacao', new.id, null);
  end if;
  return null;
end $$;
create trigger agendamentos_alertas_trg after insert or update of status, inicio on public.agendamentos
  for each row execute function public.alertas_de_agendamento();

create or replace function public.alertas_de_conversa()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.alertas_enfileirar(new.clinica_id, 'atendimento', 'atendimento', null, new.id);
  return null;
end $$;
create trigger conversas_alertas_trg after update of motivo_transbordo on public.conversas
  for each row when (old.motivo_transbordo is null and new.motivo_transbordo is not null)
  execute function public.alertas_de_conversa();

-- Reserva no máximo uma vez: se o envio falhar, o aviso não é repetido. Aviso velho é descartado.
create or replace function public.alertas_reservar(p_limite integer default 10)
returns table (id uuid, clinica_id uuid, tipo text, destino text, cliente text, cliente_telefone text,
               servico text, profissional text, inicio timestamptz, situacao text, motivo text, fuso text)
language plpgsql security definer set search_path = public as $$
begin
  update public.alertas a set status = 'falhou', erro = 'O WhatsApp ficou desconectado por muito tempo.'
   where a.status = 'pendente' and a.created_at < now() - interval '6 hours';

  return query
  with cand as (
    select a.id from public.alertas a
      join public.whatsapp_config w on w.clinica_id = a.clinica_id and w.status = 'conectado'
     where a.status = 'pendente'
     order by a.created_at limit greatest(p_limite, 0)
     for update of a skip locked
  ), r as (
    update public.alertas a set status = 'enviando' from cand where a.id = cand.id returning a.*
  )
  select r.id, r.clinica_id, r.tipo, n.telefone_e164, cl.nome, cl.telefone_e164, s.nome, p.nome, g.inicio, g.status,
         case when r.tipo = 'atendimento' then v.motivo_transbordo else g.motivo_cancelamento end, k.fuso_horario
    from r
    join public.alerta_numeros n on n.id = r.numero_id
    join public.clinicas k on k.id = r.clinica_id
    left join public.agendamentos g on g.id = r.agendamento_id
    left join public.conversas v on v.id = r.conversa_id
    left join public.clientes cl on cl.id = coalesce(g.cliente_id, v.cliente_id)
    left join public.servicos s on s.id = g.servico_id
    left join public.profissionais p on p.id = g.profissional_id
   order by r.created_at;
end $$;

revoke execute on function public.alertas_enfileirar(uuid,text,text,uuid,uuid), public.alertas_de_agendamento(),
  public.alertas_de_conversa(), public.alertas_reservar(integer) from public, anon, authenticated;
grant execute on function public.alertas_reservar(integer) to service_role;
notify pgrst, 'reload schema';
