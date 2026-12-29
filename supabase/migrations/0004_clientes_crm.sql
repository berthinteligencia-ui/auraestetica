-- =====================================================================
-- 0004 · Clientes (CRM base), consentimentos LGPD, tags, funil, notas
-- Campos sensíveis (CPF, notas) são cifrados NA APLICAÇÃO (AES-256-GCM);
-- o banco só guarda o texto cifrado e o HMAC do CPF para busca/unicidade.
-- =====================================================================

create table public.etapas_funil (
  id          uuid primary key default gen_random_uuid(),
  clinica_id  uuid not null references public.clinicas(id),
  slug        text not null,   -- novo | em_conversa | agendado | compareceu | recorrente | perdido
  nome        text not null,
  ordem       integer not null,
  cor         text,
  unique (id, clinica_id),
  unique (clinica_id, slug)
);

create table public.clientes (
  id                    uuid primary key default gen_random_uuid(),
  clinica_id            uuid not null references public.clinicas(id),
  nome                  text not null check (length(btrim(nome)) > 0),
  telefone_e164         text not null check (telefone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  email                 citext,
  cpf_cifrado           text,                              -- AES-256-GCM (aplicação)
  cpf_hash              text,                              -- HMAC-SHA256 p/ busca e unicidade
  data_nascimento       date,
  origem                text,                              -- whatsapp, indicação, instagram...
  status                text not null default 'lead' check (status in ('lead','ativo','inativo')),
  etapa_funil_id        uuid,
  responsavel_id        uuid references public.usuarios(id),
  marketing_opt_out     boolean not null default false,
  marketing_opt_out_em  timestamptz,
  anonimizado_em        timestamptz,                       -- LGPD: exclusão por anonimização
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (id, clinica_id),
  foreign key (etapa_funil_id, clinica_id) references public.etapas_funil(id, clinica_id),
  check ((cpf_cifrado is null) = (cpf_hash is null))
);
create unique index clientes_tel_uq on public.clientes (clinica_id, telefone_e164)
  where anonimizado_em is null;
create unique index clientes_cpf_uq on public.clientes (clinica_id, cpf_hash)
  where cpf_hash is not null;
create index clientes_nome_trgm on public.clientes using gin (nome gin_trgm_ops);
create index clientes_funil_idx on public.clientes (clinica_id, etapa_funil_id);

-- Registro append-only de consentimentos (estado atual = último por tipo)
create table public.consentimentos (
  id              uuid primary key default gen_random_uuid(),
  clinica_id      uuid not null references public.clinicas(id),
  cliente_id      uuid not null,
  tipo            text not null check (tipo in ('tratamento_dados','marketing','whatsapp')),
  concedido       boolean not null,                        -- false = revogação
  versao_termo    text not null,
  canal           text not null check (canal in ('whatsapp','painel','presencial','formulario')),
  ip              inet,
  registrado_por  uuid references public.usuarios(id),     -- null = o próprio cliente / IA
  created_at      timestamptz not null default now(),      -- data/hora do aceite
  foreign key (cliente_id, clinica_id) references public.clientes(id, clinica_id)
);
create index consentimentos_cliente_idx on public.consentimentos (cliente_id, tipo, created_at desc);

create table public.tags (
  id          uuid primary key default gen_random_uuid(),
  clinica_id  uuid not null references public.clinicas(id),
  nome        text not null check (length(btrim(nome)) > 0),
  cor         text,
  categoria   text,            -- origem | interesse | status | financeiro
  unique (id, clinica_id),
  unique (clinica_id, nome)
);

create table public.cliente_tags (
  clinica_id  uuid not null,
  cliente_id  uuid not null,
  tag_id      uuid not null,
  created_at  timestamptz not null default now(),
  primary key (cliente_id, tag_id),
  foreign key (cliente_id, clinica_id) references public.clientes(id, clinica_id) on delete cascade,
  foreign key (tag_id, clinica_id)     references public.tags(id, clinica_id)     on delete cascade
);
create index cliente_tags_tag_idx on public.cliente_tags (tag_id);

-- Notas internas (futuramente também escritas pelo agente de IA)
create table public.cliente_notas (
  id            uuid primary key default gen_random_uuid(),
  clinica_id    uuid not null references public.clinicas(id),
  cliente_id    uuid not null,
  autor_tipo    text not null check (autor_tipo in ('usuario','agente','sistema')),
  autor_id      uuid references public.usuarios(id),
  texto_cifrado text not null,                             -- pode conter dado de saúde
  created_at    timestamptz not null default now(),
  foreign key (cliente_id, clinica_id) references public.clientes(id, clinica_id)
);
create index cliente_notas_cliente_idx on public.cliente_notas (cliente_id, created_at desc);
