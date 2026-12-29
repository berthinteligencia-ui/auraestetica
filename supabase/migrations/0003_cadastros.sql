-- =====================================================================
-- 0003 · Cadastros: profissionais, salas, serviços
-- FKs compostas (id, clinica_id) impedem referência entre clínicas.
-- =====================================================================

create table public.profissionais (
  id                  uuid primary key default gen_random_uuid(),
  clinica_id          uuid not null references public.clinicas(id),
  usuario_id          uuid unique,                      -- opcional: profissional com login
  nome                text not null check (length(btrim(nome)) > 0),
  especialidade       text,
  registro_conselho   text,                             -- CRO, CREFITO, CRM...
  cor                 text not null default '#3b82f6' check (cor ~ '^#[0-9a-fA-F]{6}$'),
  comissao_percentual numeric(5,2) not null default 0
                      check (comissao_percentual between 0 and 100),
  ativo               boolean not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (id, clinica_id),
  foreign key (usuario_id, clinica_id) references public.usuarios(id, clinica_id)
);
create index profissionais_clinica_idx on public.profissionais (clinica_id) where ativo;

create table public.salas (
  id          uuid primary key default gen_random_uuid(),
  clinica_id  uuid not null references public.clinicas(id),
  nome        text not null check (length(btrim(nome)) > 0),
  descricao   text,
  ativa       boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, clinica_id),
  unique (clinica_id, nome)
);

create table public.servicos (
  id                   uuid primary key default gen_random_uuid(),
  clinica_id           uuid not null references public.clinicas(id),
  nome                 text not null check (length(btrim(nome)) > 0),
  descricao            text,
  duracao_min          integer not null check (duracao_min > 0),
  intervalo_apos_min   integer not null default 0 check (intervalo_apos_min >= 0),
  preco_centavos       integer not null check (preco_centavos >= 0),
  exige_sinal          boolean not null default false,
  -- Sinal: exatamente UM dos dois, conforme o tipo (dinheiro sempre em centavos)
  sinal_tipo           text check (sinal_tipo in ('percentual','valor')),
  sinal_percentual     numeric(5,2) check (sinal_percentual > 0 and sinal_percentual <= 100),
  sinal_centavos       integer check (sinal_centavos > 0),
  orientacoes_preparo  text,                            -- vira {orientacoes_preparo} nos lembretes
  ativo                boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (id, clinica_id),
  check (
    (not exige_sinal and sinal_tipo is null and sinal_percentual is null and sinal_centavos is null)
    or (exige_sinal and sinal_tipo = 'percentual' and sinal_percentual is not null and sinal_centavos is null)
    or (exige_sinal and sinal_tipo = 'valor' and sinal_centavos is not null and sinal_percentual is null)
  ),
  check (sinal_centavos is null or sinal_centavos <= preco_centavos)
);
create index servicos_clinica_idx on public.servicos (clinica_id) where ativo;

-- Quem pode executar cada serviço
create table public.servico_profissionais (
  clinica_id       uuid not null,
  servico_id       uuid not null,
  profissional_id  uuid not null,
  preco_centavos   integer check (preco_centavos >= 0),   -- override opcional do preço
  primary key (servico_id, profissional_id),
  foreign key (servico_id, clinica_id)      references public.servicos(id, clinica_id)      on delete cascade,
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id) on delete cascade
);
create index servico_profissionais_prof_idx on public.servico_profissionais (profissional_id);
