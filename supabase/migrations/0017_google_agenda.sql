-- =====================================================================
-- 0017 · Google Agenda (sincronização de agendamentos)
-- =====================================================================
-- - google_config: UMA conta Google por clínica; guarda só o refresh token CIFRADO (AES-256-GCM no app).
--   Sem acesso para o navegador (RLS ligada, sem policies, sem grants): só service_role.
-- - google_calendarios: qual agenda do Google corresponde a cada profissional + sync token (incremental).
-- - google_outbox: fila de envio ao Google. Chave = agendamento (uma linha por agendamento); o worker
--   lê o estado ATUAL do agendamento, então mudanças repetidas se fundem. O envio é idempotente
--   (id do evento = id do agendamento), logo pode ser tentado de novo sem duplicar.
-- - google_pendencias: o que a recepção precisa olhar (evento sem cliente, conflito, evento removido).
-- - bloqueios.google_event_id: eventos "de fora" bloqueiam o horário até alguém tratá-los.
-- =====================================================================

create table public.google_config (
  clinica_id             uuid primary key references public.clinicas(id) on delete cascade,
  refresh_token_cifrado  text not null,
  email_google           text,
  status                 text not null default 'conectado' check (status in ('conectado','erro_autorizacao')),
  erro                   text,
  conectado_por          uuid references public.usuarios(id),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create trigger google_config_updated_at before update on public.google_config
  for each row execute function public.set_updated_at();

create table public.google_calendarios (
  id                       uuid primary key default gen_random_uuid(),
  clinica_id               uuid not null references public.clinicas(id) on delete cascade,
  profissional_id          uuid not null,
  calendario_id            text not null check (length(calendario_id) between 1 and 300),
  calendario_nome          text,
  sync_token               text,
  page_token               text,                         -- retomada de uma sincronização grande interrompida entre páginas
  ultima_sincronizacao_em  timestamptz,
  ultimo_erro              text,
  ignorados                integer not null default 0,   -- eventos recorrentes/sem horário ignorados na última sincronização
  created_at               timestamptz not null default now(),
  unique (id, clinica_id),
  unique (profissional_id),
  unique (clinica_id, calendario_id),
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id) on delete cascade
);

alter table public.bloqueios add column google_event_id text;
create unique index bloqueios_google_uq on public.bloqueios (clinica_id, google_event_id) where google_event_id is not null;

create table public.google_outbox (
  agendamento_id   uuid primary key references public.agendamentos(id) on delete cascade,
  clinica_id       uuid not null references public.clinicas(id) on delete cascade,
  status           text not null default 'pendente' check (status in ('pendente','enviando','falhou')),
  tentativas       integer not null default 0,
  proxima_em       timestamptz not null default now(),
  reservado_em     timestamptz,
  remover_de       text,                 -- agenda antiga (profissional trocado): o evento sai de lá
  erro             text,
  created_at       timestamptz not null default now()
);
create index google_outbox_fila_idx on public.google_outbox (proxima_em) where status = 'pendente';

create table public.google_pendencias (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references public.clinicas(id) on delete cascade,
  profissional_id  uuid,
  google_event_id  text not null,
  tipo             text not null check (tipo in ('sem_cliente','cliente_identificado','conflito_horario','excluido_no_google')),
  resumo           text,                 -- título do evento, truncado
  inicio           timestamptz,
  fim              timestamptz,
  cliente_id       uuid,
  agendamento_id   uuid,
  criada_em        timestamptz not null default now(),
  resolvida_em     timestamptz,
  resolvida_por    uuid references public.usuarios(id),
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id) on delete cascade,
  foreign key (cliente_id, clinica_id) references public.clientes(id, clinica_id),
  foreign key (agendamento_id, clinica_id) references public.agendamentos(id, clinica_id) on delete cascade
);
create unique index google_pendencias_aberta_uq on public.google_pendencias (clinica_id, google_event_id, tipo) where resolvida_em is null;

-- ---------------------------------------------------------------------
-- Fila de saída: todo agendamento relevante de um profissional com agenda Google vira um item
-- ---------------------------------------------------------------------
create or replace function public.google_outbox_enfileirar()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_antigo text;
begin
  if tg_op = 'UPDATE' and old.profissional_id is distinct from new.profissional_id then
    select g.calendario_id into v_antigo from public.google_calendarios g where g.profissional_id = old.profissional_id;
  end if;
  if v_antigo is null and not exists (select 1 from public.google_calendarios g where g.profissional_id = new.profissional_id) then
    return new;
  end if;
  insert into public.google_outbox (agendamento_id, clinica_id, remover_de)
    values (new.id, new.clinica_id, v_antigo)
  on conflict (agendamento_id) do update
     set status = 'pendente', tentativas = 0, proxima_em = now(), reservado_em = null, erro = null,
         remover_de = coalesce(excluded.remover_de, public.google_outbox.remover_de);
  return new;
end $$;

-- Só colunas que mudam o evento: gravar google_event_id/google_etag NÃO realimenta a fila (sem laço).
create trigger agendamentos_google_trg
  after insert or update of inicio, fim, status, profissional_id, servico_id, sala_id, cliente_id on public.agendamentos
  for each row execute function public.google_outbox_enfileirar();

create or replace function public.google_enfileirar_futuros(p_clinica uuid, p_profissional uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  insert into public.google_outbox (agendamento_id, clinica_id)
    select a.id, a.clinica_id from public.agendamentos a
     where a.clinica_id = p_clinica and a.profissional_id = p_profissional
       and a.fim > now() - interval '1 day' and a.status not in ('cancelado')
  on conflict (agendamento_id) do update set status = 'pendente', tentativas = 0, proxima_em = now(), reservado_em = null, erro = null;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.google_outbox_reservar(p_limite integer default 20)
returns table (agendamento_id uuid, clinica_id uuid, tentativas integer, remover_de text)
language plpgsql security definer set search_path = public as $$
begin
  -- travado em 'enviando': pode voltar para a fila porque o envio é idempotente
  update public.google_outbox o set status = 'pendente', reservado_em = null
   where o.status = 'enviando' and o.reservado_em < now() - interval '10 minutes';
  return query
  with sel as (
    select o.agendamento_id from public.google_outbox o
     where o.status = 'pendente' and o.proxima_em <= now()
       and exists (select 1 from public.google_config c where c.clinica_id = o.clinica_id and c.status = 'conectado')
     order by o.proxima_em limit greatest(p_limite, 0)
       for update of o skip locked)
  update public.google_outbox o set status = 'enviando', reservado_em = now()
    from sel where o.agendamento_id = sel.agendamento_id
  returning o.agendamento_id, o.clinica_id, o.tentativas, o.remover_de;
end $$;

create or replace function public.google_outbox_concluir(p_agendamento uuid, p_ok boolean, p_erro text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_ok then
    -- se uma mudança nova chegou durante o envio, o item voltou a 'pendente' e fica na fila
    delete from public.google_outbox where agendamento_id = p_agendamento and status = 'enviando';
  else
    update public.google_outbox
       set tentativas = tentativas + 1,
           status = case when tentativas + 1 >= 5 then 'falhou' else 'pendente' end,
           proxima_em = now() + make_interval(mins => power(2, tentativas + 1)::integer),
           reservado_em = null, erro = left(p_erro, 300)
     where agendamento_id = p_agendamento and status = 'enviando';
  end if;
end $$;

-- Tudo o que o worker precisa para montar o evento (nome só o primeiro; sem telefone/e-mail/observações)
create or replace function public.google_dados_agendamento(p_agendamento uuid)
returns table (id uuid, clinica_id uuid, status text, inicio timestamptz, fim timestamptz, google_event_id text,
               servico text, cliente_primeiro_nome text, profissional text, sala text, fuso text, calendario_id text)
language sql stable security definer set search_path = public as $$
  select a.id, a.clinica_id, a.status, a.inicio, a.fim, a.google_event_id,
         s.nome, split_part(btrim(c.nome), ' ', 1), p.nome, sa.nome, cl.fuso_horario, g.calendario_id
    from public.agendamentos a
    join public.servicos s on s.id = a.servico_id
    join public.clientes c on c.id = a.cliente_id
    join public.profissionais p on p.id = a.profissional_id
    join public.clinicas cl on cl.id = a.clinica_id
    left join public.salas sa on sa.id = a.sala_id
    left join public.google_calendarios g on g.profissional_id = a.profissional_id
   where a.id = p_agendamento
$$;

create or replace function public.google_vincular_evento(p_agendamento uuid, p_event_id text, p_etag text)
returns void language sql security definer set search_path = public as $$
  update public.agendamentos set google_event_id = p_event_id, google_etag = p_etag where id = p_agendamento
$$;

-- ---------------------------------------------------------------------
-- Entrada (Google -> sistema)
-- ---------------------------------------------------------------------
create or replace function public.google_bloqueio_upsert(
  p_clinica uuid, p_profissional uuid, p_event_id text, p_inicio timestamptz, p_fim timestamptz, p_motivo text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if p_fim <= p_inicio then raise exception 'Intervalo inválido.'; end if;
  insert into public.bloqueios (clinica_id, profissional_id, inicio, fim, tipo, motivo, google_event_id)
    values (p_clinica, p_profissional, p_inicio, p_fim, 'bloqueio', left(p_motivo, 200), p_event_id)
  on conflict (clinica_id, google_event_id) where google_event_id is not null
  do update set inicio = excluded.inicio, fim = excluded.fim, motivo = excluded.motivo, profissional_id = excluded.profissional_id
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.google_bloqueio_remover(p_clinica uuid, p_event_id text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  delete from public.bloqueios where clinica_id = p_clinica and google_event_id = p_event_id;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Evento de fora que sumiu do Google: as pendências abertas dele (cliente/sem cliente) perdem o sentido
create or replace function public.google_pendencias_resolver_evento(p_clinica uuid, p_event_id text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.google_pendencias set resolvida_em = now()
   where clinica_id = p_clinica and google_event_id = p_event_id and resolvida_em is null
     and tipo in ('sem_cliente','cliente_identificado');
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Sem sincronização (desligar profissional, trocar de agenda, desconectar) os bloqueios vindos do
-- Google ficariam para sempre: remove-os (e as pendências deles). p_profissional null = a clínica toda.
create or replace function public.google_limpar_bloqueios(p_clinica uuid, p_profissional uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.google_pendencias set resolvida_em = now()
   where clinica_id = p_clinica and resolvida_em is null and tipo in ('sem_cliente','cliente_identificado')
     and (p_profissional is null or profissional_id = p_profissional);
  delete from public.bloqueios
   where clinica_id = p_clinica and google_event_id is not null
     and (p_profissional is null or profissional_id = p_profissional);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.google_pendencia_registrar(
  p_clinica uuid, p_profissional uuid, p_event_id text, p_tipo text, p_resumo text,
  p_inicio timestamptz, p_fim timestamptz, p_cliente uuid default null, p_agendamento uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into public.google_pendencias (clinica_id, profissional_id, google_event_id, tipo, resumo, inicio, fim, cliente_id, agendamento_id)
    values (p_clinica, p_profissional, p_event_id, p_tipo, left(p_resumo, 120), p_inicio, p_fim, p_cliente, p_agendamento)
  on conflict (clinica_id, google_event_id, tipo) where resolvida_em is null
  do update set resumo = excluded.resumo, inicio = excluded.inicio, fim = excluded.fim,
                cliente_id = excluded.cliente_id, agendamento_id = excluded.agendamento_id
  returning id into v_id;
  return v_id;
end $$;

-- Cliente identificado por telefone/e-mail: só devolve se for EXATAMENTE um (ambiguidade = ninguém)
create or replace function public.google_achar_cliente(p_clinica uuid, p_telefones text[], p_emails text[])
returns uuid language sql stable security definer set search_path = public as $$
  select case when count(distinct c.id) = 1 then (array_agg(distinct c.id))[1] end
    from public.clientes c
   where c.clinica_id = p_clinica and c.anonimizado_em is null
     and (c.telefone_e164 = any (coalesce(p_telefones, '{}'))
          or (c.email is not null and c.email::text = any (coalesce(p_emails, '{}'))))
$$;

-- ---------------------------------------------------------------------
-- Painel: resolver pendência (admin/atendente)
-- ---------------------------------------------------------------------
create or replace function public.resolver_pendencia_google(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.'; end if;
  update public.google_pendencias set resolvida_em = now(), resolvida_por = auth.uid()
   where id = p_id and clinica_id = public.auth_clinica_id() and resolvida_em is null;
  if not found then raise exception 'Pendência não encontrada.'; end if;
end $$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.google_config enable row level security;
alter table public.google_calendarios enable row level security;
alter table public.google_outbox enable row level security;
alter table public.google_pendencias enable row level security;
revoke all on public.google_config, public.google_outbox from anon, authenticated;
revoke all on public.google_calendarios, public.google_pendencias from anon;
revoke insert, update, delete, truncate on public.google_calendarios, public.google_pendencias from authenticated;

create policy google_calendarios_ler on public.google_calendarios for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy google_pendencias_ler on public.google_pendencias for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

revoke execute on function
  public.google_outbox_enfileirar(), public.google_enfileirar_futuros(uuid,uuid), public.google_outbox_reservar(integer),
  public.google_outbox_concluir(uuid,boolean,text), public.google_dados_agendamento(uuid), public.google_vincular_evento(uuid,text,text),
  public.google_bloqueio_upsert(uuid,uuid,text,timestamptz,timestamptz,text), public.google_bloqueio_remover(uuid,text),
  public.google_pendencia_registrar(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid,uuid), public.google_achar_cliente(uuid,text[],text[]),
  public.google_pendencias_resolver_evento(uuid,text), public.google_limpar_bloqueios(uuid,uuid),
  public.resolver_pendencia_google(uuid)
  from public, anon, authenticated;
grant execute on function
  public.google_enfileirar_futuros(uuid,uuid), public.google_outbox_reservar(integer),
  public.google_outbox_concluir(uuid,boolean,text), public.google_dados_agendamento(uuid), public.google_vincular_evento(uuid,text,text),
  public.google_bloqueio_upsert(uuid,uuid,text,timestamptz,timestamptz,text), public.google_bloqueio_remover(uuid,text),
  public.google_pendencia_registrar(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid,uuid), public.google_achar_cliente(uuid,text[],text[]),
  public.google_pendencias_resolver_evento(uuid,text), public.google_limpar_bloqueios(uuid,uuid)
  to service_role;
grant execute on function public.resolver_pendencia_google(uuid) to authenticated;
