-- =====================================================================
-- 0010 · Agenda: configuração, horários de trabalho, bloqueios,
--        agendamentos (com TRAVA no banco) e lista de espera
-- =====================================================================

-- Regras da agenda por clínica
create table public.config_agenda (
  clinica_id              uuid primary key references public.clinicas(id) on delete cascade,
  antecedencia_min_horas  integer not null default 2   check (antecedencia_min_horas >= 0),
  limite_remarcacoes      integer not null default 2   check (limite_remarcacoes >= 0),
  slot_min                integer not null default 15  check (slot_min between 5 and 120),
  janela_max_dias         integer not null default 90  check (janela_max_dias between 1 and 365),
  horas_expirar_sinal     integer not null default 2   check (horas_expirar_sinal > 0),
  updated_at              timestamptz not null default now()
);
create trigger config_agenda_updated_at before update on public.config_agenda
  for each row execute function public.set_updated_at();

insert into public.config_agenda (clinica_id) select id from public.clinicas on conflict do nothing;

create or replace function public.provisionar_config_agenda()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.config_agenda (clinica_id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger clinicas_config_agenda after insert on public.clinicas
  for each row execute function public.provisionar_config_agenda();

-- Expediente semanal do profissional (vários blocos por dia = intervalos/almoço)
create table public.horarios_trabalho (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references public.clinicas(id),
  profissional_id  uuid not null,
  dia_semana       smallint not null check (dia_semana between 0 and 6),   -- 0 = domingo
  hora_inicio      time not null,
  hora_fim         time not null,
  created_at       timestamptz not null default now(),
  unique (id, clinica_id),
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id) on delete cascade,
  check (hora_fim > hora_inicio),
  -- blocos do mesmo profissional no mesmo dia não podem se sobrepor
  exclude using gist (
    profissional_id with =,
    dia_semana with =,
    tsrange(date '2000-01-01' + hora_inicio, date '2000-01-01' + hora_fim) with &&
  )
);
create index horarios_trabalho_prof_idx on public.horarios_trabalho (profissional_id, dia_semana);

-- Folgas, feriados e bloqueios. profissional_id e sala_id nulos = clínica inteira.
create table public.bloqueios (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references public.clinicas(id),
  profissional_id  uuid,
  sala_id          uuid,
  inicio           timestamptz not null,
  fim              timestamptz not null,
  tipo             text not null default 'bloqueio' check (tipo in ('folga','feriado','bloqueio')),
  motivo           text,
  criado_por       uuid references public.usuarios(id),
  created_at       timestamptz not null default now(),
  unique (id, clinica_id),
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id) on delete cascade,
  foreign key (sala_id, clinica_id) references public.salas(id, clinica_id) on delete cascade,
  check (fim > inicio)
);
create index bloqueios_periodo_idx on public.bloqueios (clinica_id, inicio, fim);

-- Agendamentos
create table public.agendamentos (
  id                   uuid primary key default gen_random_uuid(),
  clinica_id           uuid not null references public.clinicas(id),
  cliente_id           uuid not null,
  profissional_id      uuid not null,
  servico_id           uuid not null,
  sala_id              uuid,
  inicio               timestamptz not null,
  fim                  timestamptz not null,                 -- fim do atendimento
  intervalo_apos_min   integer not null default 0 check (intervalo_apos_min >= 0),
  fim_ocupado          timestamptz not null,                 -- fim + intervalo (preenchido por trigger)
  status               text not null default 'pre_agendado'
                       check (status in ('pre_agendado','confirmado','em_atendimento','concluido','faltou','cancelado')),
  origem               text not null default 'painel' check (origem in ('painel','agente','google')),
  encaixe              boolean not null default false,
  preco_centavos       integer not null check (preco_centavos >= 0),   -- foto do preço na criação
  observacoes          text,
  remarcacoes          integer not null default 0 check (remarcacoes >= 0),
  expira_em            timestamptz,                          -- pré-agendamento aguardando sinal
  confirmado_em        timestamptz,
  iniciado_em          timestamptz,
  concluido_em         timestamptz,
  cancelado_em         timestamptz,
  motivo_cancelamento  text,
  criado_por           uuid references public.usuarios(id),
  google_event_id      text,                                 -- Fase 6b (Google Agenda)
  google_etag          text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (id, clinica_id),
  foreign key (cliente_id, clinica_id)      references public.clientes(id, clinica_id),
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id),
  foreign key (servico_id, clinica_id)      references public.servicos(id, clinica_id),
  foreign key (sala_id, clinica_id)         references public.salas(id, clinica_id),
  check (fim > inicio),
  check (fim_ocupado >= fim),

  -- TRAVA DE VERDADE: mesmo com bug no app/IA/concorrência, o banco recusa choque de horário.
  -- Cancelado e faltou liberam o horário.
  constraint agendamentos_sem_choque_profissional exclude using gist (
    profissional_id with =,
    tstzrange(inicio, fim_ocupado, '[)') with &&
  ) where (status not in ('cancelado','faltou')),
  constraint agendamentos_sem_choque_sala exclude using gist (
    sala_id with =,
    tstzrange(inicio, fim_ocupado, '[)') with &&
  ) where (sala_id is not null and status not in ('cancelado','faltou'))
);
create index agendamentos_agenda_idx   on public.agendamentos (clinica_id, inicio);
create index agendamentos_prof_idx     on public.agendamentos (profissional_id, inicio);
create index agendamentos_cliente_idx  on public.agendamentos (cliente_id, inicio desc);
create index agendamentos_expira_idx   on public.agendamentos (expira_em) where status = 'pre_agendado' and expira_em is not null;
create unique index agendamentos_google_uq on public.agendamentos (clinica_id, google_event_id) where google_event_id is not null;

create trigger agendamentos_updated_at before update on public.agendamentos
  for each row execute function public.set_updated_at();

-- Lista de espera
create table public.lista_espera (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references public.clinicas(id),
  cliente_id       uuid not null,
  servico_id       uuid not null,
  profissional_id  uuid,                         -- nulo = qualquer profissional
  data_de          date,
  data_ate         date,
  periodo          text not null default 'qualquer' check (periodo in ('manha','tarde','qualquer')),
  status           text not null default 'aguardando' check (status in ('aguardando','notificado','atendido','cancelado')),
  observacao       text,
  criado_por       uuid references public.usuarios(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (id, clinica_id),
  foreign key (cliente_id, clinica_id)      references public.clientes(id, clinica_id),
  foreign key (servico_id, clinica_id)      references public.servicos(id, clinica_id),
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id),
  check (data_ate is null or data_de is null or data_ate >= data_de)
);
create index lista_espera_status_idx on public.lista_espera (clinica_id, status, created_at);
create trigger lista_espera_updated_at before update on public.lista_espera
  for each row execute function public.set_updated_at();
