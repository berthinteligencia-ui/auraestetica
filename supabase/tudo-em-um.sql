-- >>> 0001_extensoes_base.sql
-- =====================================================================
-- 0001 · Extensões e funções utilitárias
-- =====================================================================
create extension if not exists pgcrypto;
create extension if not exists citext;
create extension if not exists pg_trgm;
create extension if not exists btree_gist;   -- usada na Fase 2 (anti-overbooking de agenda)

-- Mantém updated_at sempre atualizado
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end $$;


-- >>> 0002_clinicas_usuarios_papeis.sql
-- =====================================================================
-- 0002 · Clínicas, usuários e papéis (multi-clínica + RLS)
--
-- Papéis:
--   admin        -> controla tudo da clínica, inclusive usuários e integrações
--   atendente    -> recepção: agenda, clientes, inbox do WhatsApp
--   profissional -> vê a própria agenda e os clientes que atende
--   financeiro   -> cobranças, caixa, comissões e relatórios
--
-- Regras de segurança importantes:
--   * 1 usuário pertence a exatamente 1 clínica.
--   * Não existe cadastro público: usuários são criados pelo servidor
--     (convite do admin, usando a service role, que ignora RLS).
--   * Ninguém muda o próprio papel; só admin altera papéis.
--   * Sempre sobra pelo menos 1 admin ativo por clínica.
--   * Usuário não é apagado, é desativado (preserva auditoria).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Clínicas
-- ---------------------------------------------------------------------
create table public.clinicas (
  id            uuid primary key default gen_random_uuid(),
  nome          text not null,
  razao_social  text,
  cnpj          text,
  telefone      text,
  email         citext,
  endereco      jsonb not null default '{}'::jsonb,
  ramo          text,
  fuso_horario  text not null default 'America/Sao_Paulo',
  ativo         boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create trigger clinicas_updated_at
  before update on public.clinicas
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- Papéis (catálogo). Tabela em vez de ENUM para permitir novos papéis
-- ("outros") no futuro sem alterar tipo, só inserindo uma linha.
-- ---------------------------------------------------------------------
create table public.papeis (
  papel      text primary key,
  nome       text not null,
  descricao  text not null,
  ordem      smallint not null
);

insert into public.papeis (papel, nome, descricao, ordem) values
  ('admin',        'Administrador', 'Acesso total à clínica: usuários, configurações, integrações e dados.', 1),
  ('atendente',    'Atendente',     'Recepção: agenda, cadastro de clientes e conversas do WhatsApp.',       2),
  ('profissional', 'Profissional',  'Vê a própria agenda e os clientes que atende.',                          3),
  ('financeiro',   'Financeiro',    'Cobranças, caixa, comissões e relatórios financeiros.',                  4);

-- ---------------------------------------------------------------------
-- Usuários da clínica (1:1 com auth.users do Supabase)
-- ---------------------------------------------------------------------
create table public.usuarios (
  id            uuid primary key references auth.users(id) on delete cascade,
  clinica_id    uuid not null references public.clinicas(id),
  nome          text not null check (length(btrim(nome)) > 0),
  email         citext not null,
  telefone      text,
  papel         text not null references public.papeis(papel),
  ativo         boolean not null default true,
  ultimo_acesso timestamptz,
  convidado_por uuid references public.usuarios(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (id, clinica_id),
  unique (clinica_id, email)
);

create index usuarios_clinica_papel_idx on public.usuarios (clinica_id, papel) where ativo;

create trigger usuarios_updated_at
  before update on public.usuarios
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- Helpers de RLS
-- SECURITY DEFINER para consultar "usuarios" sem cair em recursão de política.
-- ---------------------------------------------------------------------
create or replace function public.auth_clinica_id()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select clinica_id from public.usuarios where id = auth.uid() and ativo
$$;

create or replace function public.auth_papel()
returns text
language sql stable security definer
set search_path = public
as $$
  select papel from public.usuarios where id = auth.uid() and ativo
$$;

create or replace function public.tem_papel(variadic papeis text[])
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce(public.auth_papel() = any(papeis), false)
$$;

revoke all on function public.auth_clinica_id(), public.auth_papel(), public.tem_papel(text[]) from public;
-- o Supabase concede EXECUTE a anon explicitamente; revogar de PUBLIC não basta
revoke execute on function public.auth_clinica_id(), public.auth_papel(), public.tem_papel(text[]) from anon;
grant execute on function public.auth_clinica_id(), public.auth_papel(), public.tem_papel(text[]) to authenticated;

-- ---------------------------------------------------------------------
-- Proteções por trigger (valem inclusive para a service role)
-- ---------------------------------------------------------------------
create or replace function public.usuarios_protege()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  admins_restantes integer;
begin
  if tg_op = 'UPDATE' then
    if new.id <> old.id or new.clinica_id <> old.clinica_id then
      raise exception 'Não é permitido trocar o id ou a clínica de um usuário.';
    end if;
  end if;

  -- Rebaixar/desativar/remover um admin exige que reste outro admin ativo.
  if old.papel = 'admin' and old.ativo
     and (tg_op = 'DELETE' or new.papel <> 'admin' or not new.ativo) then
    -- trava a clínica para serializar rebaixamentos simultâneos de admins
    perform 1 from public.clinicas where id = old.clinica_id for update;
    select count(*) into admins_restantes
      from public.usuarios
     where clinica_id = old.clinica_id and papel = 'admin' and ativo and id <> old.id;
    if admins_restantes = 0 then
      raise exception 'A clínica precisa ter pelo menos um administrador ativo.';
    end if;
  end if;

  return case tg_op when 'DELETE' then old else new end;
end $$;

create trigger usuarios_protege_upd
  before update on public.usuarios
  for each row execute function public.usuarios_protege();

create trigger usuarios_protege_del
  before delete on public.usuarios
  for each row execute function public.usuarios_protege();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
alter table public.papeis    enable row level security;
alter table public.clinicas  enable row level security;
alter table public.usuarios  enable row level security;

-- Catálogo de papéis: leitura para qualquer usuário logado.
create policy papeis_ler on public.papeis
  for select to authenticated using (true);

-- Clínica: todos veem a própria; só admin altera. Sem INSERT/DELETE pelo cliente.
create policy clinicas_ler on public.clinicas
  for select to authenticated
  using (id = public.auth_clinica_id());

create policy clinicas_atualizar on public.clinicas
  for update to authenticated
  using (id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (id = public.auth_clinica_id() and public.tem_papel('admin'));

-- Usuários: todos veem os colegas da própria clínica (nomes na agenda/inbox).
create policy usuarios_ler on public.usuarios
  for select to authenticated
  using (clinica_id = public.auth_clinica_id());

-- Só admin altera usuários (papel, ativo, nome...). Criação é feita pelo
-- servidor (convite) com a service role; não há policy de INSERT/DELETE.
create policy usuarios_atualizar_admin on public.usuarios
  for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

-- ---------------------------------------------------------------------
-- Perfil próprio: qualquer usuário edita apenas nome/telefone de si mesmo,
-- via função (evita abrir UPDATE direto e a escalada de papel).
-- ---------------------------------------------------------------------
create or replace function public.atualizar_meu_perfil(p_nome text, p_telefone text default null)
returns void
language sql security definer
set search_path = public
as $$
  update public.usuarios
     set nome = coalesce(nullif(btrim(p_nome), ''), nome),
         telefone = p_telefone
   where id = auth.uid() and ativo
$$;

revoke all on function public.atualizar_meu_perfil(text, text) from public;
revoke execute on function public.atualizar_meu_perfil(text, text) from anon;
grant execute on function public.atualizar_meu_perfil(text, text) to authenticated;

-- ---------------------------------------------------------------------
-- Visão amigável do usuário logado (usada pelo frontend após o login)
-- ---------------------------------------------------------------------
create or replace view public.meu_perfil
with (security_invoker = true) as
select u.id, u.clinica_id, u.nome, u.email, u.telefone, u.papel, p.nome as papel_nome,
       c.nome as clinica_nome, c.fuso_horario
  from public.usuarios u
  join public.papeis p   on p.papel = u.papel
  join public.clinicas c on c.id = u.clinica_id
 where u.id = auth.uid() and u.ativo;


-- >>> 0003_cadastros.sql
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


-- >>> 0004_clientes_crm.sql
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


-- >>> 0005_auditoria.sql
-- =====================================================================
-- 0005 · Auditoria, triggers de updated_at e imutabilidade
-- =====================================================================

create table public.logs_auditoria (
  id          bigint generated always as identity primary key,
  clinica_id  uuid not null,
  usuario_id  uuid,                -- null = sistema / IA / webhook
  acao        text not null,       -- INSERT|UPDATE|DELETE|LEITURA|EXPORTACAO|EXCLUSAO_LGPD
  tabela      text not null,
  registro_id uuid,
  antes       jsonb,
  depois      jsonb,
  ip          inet,
  created_at  timestamptz not null default now()
);
create index logs_auditoria_clinica_idx on public.logs_auditoria (clinica_id, created_at desc);
create index logs_auditoria_registro_idx on public.logs_auditoria (clinica_id, tabela, registro_id);

-- Auditoria genérica por linha (grava quem, o quê, antes e depois).
--
-- LGPD: o log é IMUTÁVEL, então NUNCA pode conter dados pessoais do titular — senão o
-- direito de exclusão (anonimização) ficaria impossível de cumprir. Para "clientes" os
-- campos pessoais são removidos do antes/depois; fica registrado apenas QUAIS campos
-- pessoais mudaram (em "_campos_pessoais_alterados"), além de quem e quando.
create or replace function public.audit_row()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  r         jsonb := to_jsonb(coalesce(new, old));
  o         jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end;
  n         jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end;
  pessoais  text[] := case tg_table_name
                      when 'clientes' then array['nome','telefone_e164','email','cpf_cifrado','cpf_hash','data_nascimento','origem']
                      when 'agendamentos' then array['observacoes']   -- texto livre pode citar o cliente
                      else array[]::text[] end;
  alterados text[];
begin
  if cardinality(pessoais) > 0 then
    if tg_op = 'UPDATE' then
      select coalesce(array_agg(k order by k), array[]::text[]) into alterados
        from unnest(pessoais) k
       where o -> k is distinct from n -> k;
    end if;
    o := o - pessoais;
    n := n - pessoais;
    if alterados is not null and n is not null then
      n := n || jsonb_build_object('_campos_pessoais_alterados', to_jsonb(alterados));
    end if;
  end if;

  insert into public.logs_auditoria (clinica_id, usuario_id, acao, tabela, registro_id, antes, depois)
  values ((r->>'clinica_id')::uuid, auth.uid(), tg_op, tg_table_name, (r->>'id')::uuid, o, n);
  return null;
end $$;

-- Registros imutáveis: nem a service role consegue alterar/apagar
create or replace function public.bloquear_alteracao()
returns trigger
language plpgsql
as $$
begin
  raise exception 'A tabela % é imutável (apenas inserção).', tg_table_name;
end $$;

create trigger logs_auditoria_imutavel
  before update or delete on public.logs_auditoria
  for each row execute function public.bloquear_alteracao();

create trigger consentimentos_imutavel
  before update or delete on public.consentimentos
  for each row execute function public.bloquear_alteracao();

-- updated_at
create trigger profissionais_updated_at before update on public.profissionais
  for each row execute function public.set_updated_at();
create trigger salas_updated_at before update on public.salas
  for each row execute function public.set_updated_at();
create trigger servicos_updated_at before update on public.servicos
  for each row execute function public.set_updated_at();
create trigger clientes_updated_at before update on public.clientes
  for each row execute function public.set_updated_at();

-- Auditoria de alterações (AFTER, para registrar o estado final)
create trigger usuarios_audit after insert or update or delete on public.usuarios
  for each row execute function public.audit_row();
create trigger profissionais_audit after insert or update or delete on public.profissionais
  for each row execute function public.audit_row();
create trigger servicos_audit after insert or update or delete on public.servicos
  for each row execute function public.audit_row();
create trigger clientes_audit after insert or update or delete on public.clientes
  for each row execute function public.audit_row();
create trigger consentimentos_audit after insert on public.consentimentos
  for each row execute function public.audit_row();

-- Registro explícito de eventos que não são alteração de linha
-- (leitura de ficha, exportação, exclusão LGPD). Chamada pelo servidor.
create or replace function public.registrar_evento(
  p_acao text, p_tabela text, p_registro_id uuid, p_ip inet default null
) returns void
language sql security definer
set search_path = public
as $$
  insert into public.logs_auditoria (clinica_id, usuario_id, acao, tabela, registro_id, ip)
  select clinica_id, id, p_acao, p_tabela, p_registro_id, p_ip
    from public.usuarios where id = auth.uid() and ativo
$$;

revoke all on function public.registrar_evento(text, text, uuid, inet) from public;
revoke execute on function public.registrar_evento(text, text, uuid, inet) from anon;
grant execute on function public.registrar_evento(text, text, uuid, inet) to authenticated;


-- >>> 0006_rls.sql
-- =====================================================================
-- 0006 · RLS das tabelas de cadastros, CRM e auditoria
--
-- Matriz (Fase 1):
--   profissionais/salas/servicos/servico_profissionais
--       ler: todos da clínica · escrever: admin
--   etapas_funil     ler: todos · escrever: admin
--   tags/cliente_tags ler: todos · escrever: admin, atendente
--   clientes         ler: admin, atendente, financeiro, profissional
--                    escrever: admin, atendente
--   consentimentos   ler/inserir: admin, atendente (imutável)
--   cliente_notas    ler/inserir: admin, atendente, profissional (imutável)
--   logs_auditoria   ler: admin (gravado só por triggers/servidor)
-- =====================================================================

-- Privilégios: nada para anon; tabelas imutáveis sem UPDATE/DELETE.
revoke all on all tables in schema public from anon;
revoke update, delete on public.consentimentos, public.cliente_notas from authenticated;
revoke insert, update, delete, truncate on public.logs_auditoria from authenticated;
revoke insert, update, delete, truncate on public.papeis from authenticated;

alter table public.profissionais          enable row level security;
alter table public.salas                  enable row level security;
alter table public.servicos               enable row level security;
alter table public.servico_profissionais  enable row level security;
alter table public.etapas_funil           enable row level security;
alter table public.clientes               enable row level security;
alter table public.consentimentos         enable row level security;
alter table public.tags                   enable row level security;
alter table public.cliente_tags           enable row level security;
alter table public.cliente_notas          enable row level security;
alter table public.logs_auditoria         enable row level security;

-- Leitura para todos da clínica + escrita só do admin
do $$
declare t text;
begin
  foreach t in array array['profissionais','salas','servicos','servico_profissionais','etapas_funil']
  loop
    execute format($f$create policy %I on public.%I for select to authenticated
                      using (clinica_id = public.auth_clinica_id())$f$, t || '_ler', t);
    execute format($f$create policy %I on public.%I for all to authenticated
                      using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
                      with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))$f$,
                   t || '_escrever_admin', t);
  end loop;
end $$;

-- Tags: leitura geral; escrita admin/atendente
do $$
declare t text;
begin
  foreach t in array array['tags','cliente_tags']
  loop
    execute format($f$create policy %I on public.%I for select to authenticated
                      using (clinica_id = public.auth_clinica_id())$f$, t || '_ler', t);
    execute format($f$create policy %I on public.%I for all to authenticated
                      using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'))
                      with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'))$f$,
                   t || '_escrever', t);
  end loop;
end $$;

-- Clientes
create policy clientes_ler on public.clientes for select to authenticated
  using (clinica_id = public.auth_clinica_id()
         and public.tem_papel('admin','atendente','financeiro','profissional'));

create policy clientes_escrever on public.clientes for all to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

-- Consentimentos (somente leitura e inserção)
create policy consentimentos_ler on public.consentimentos for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

create policy consentimentos_inserir on public.consentimentos for insert to authenticated
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente')
              and registrado_por = auth.uid());

-- Notas internas (somente leitura e inserção; autor = quem está logado)
create policy cliente_notas_ler on public.cliente_notas for select to authenticated
  using (clinica_id = public.auth_clinica_id()
         and public.tem_papel('admin','atendente','profissional'));

create policy cliente_notas_inserir on public.cliente_notas for insert to authenticated
  with check (clinica_id = public.auth_clinica_id()
              and public.tem_papel('admin','atendente','profissional')
              and autor_tipo = 'usuario' and autor_id = auth.uid());

-- Auditoria: só admin lê
create policy logs_auditoria_ler on public.logs_auditoria for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));


-- >>> 0007_provisionar_clinica.sql
-- =====================================================================
-- 0007 · Provisionamento de nova clínica
-- Ao criar uma clínica, nascem automaticamente o funil e as tags padrão.
-- =====================================================================

create or replace function public.provisionar_clinica()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  insert into public.etapas_funil (clinica_id, slug, nome, ordem, cor) values
    (new.id, 'novo',        'Novo',        1, '#64748b'),
    (new.id, 'em_conversa', 'Em conversa', 2, '#3b82f6'),
    (new.id, 'agendado',    'Agendado',    3, '#8b5cf6'),
    (new.id, 'compareceu',  'Compareceu',  4, '#22c55e'),
    (new.id, 'recorrente',  'Recorrente',  5, '#14b8a6'),
    (new.id, 'perdido',     'Perdido',     6, '#ef4444');

  insert into public.tags (clinica_id, nome, cor, categoria) values
    (new.id, 'Inadimplente',      '#ef4444', 'financeiro'),
    (new.id, 'Origem: WhatsApp',  '#22c55e', 'origem'),
    (new.id, 'Origem: Indicação', '#f59e0b', 'origem'),
    (new.id, 'Origem: Instagram', '#ec4899', 'origem'),
    (new.id, 'VIP',               '#8b5cf6', 'status');
  return new;
end $$;

create trigger clinicas_provisionar
  after insert on public.clinicas
  for each row execute function public.provisionar_clinica();


-- >>> 0008_funcoes_perfil.sql
-- =====================================================================
-- 0008 · Registro do último acesso do usuário logado
-- (usuários não têm UPDATE direto na própria linha; só via função)
-- =====================================================================
create or replace function public.registrar_ultimo_acesso()
returns void
language sql security definer
set search_path = public
as $$
  update public.usuarios set ultimo_acesso = now() where id = auth.uid() and ativo
$$;

revoke all on function public.registrar_ultimo_acesso() from public;
revoke execute on function public.registrar_ultimo_acesso() from anon;
grant execute on function public.registrar_ultimo_acesso() to authenticated;


-- >>> 0009_lgpd_anonimizacao.sql
-- =====================================================================
-- 0009 · LGPD: direito de exclusão (anonimização) do cliente
--
-- Apaga dados pessoais e notas, mas MANTÉM a linha (para não quebrar
-- agendamentos/financeiro futuros) e os consentimentos (prova legal).
-- Somente admin. Fica registrado em logs_auditoria (EXCLUSAO_LGPD).
-- =====================================================================
create or replace function public.anonimizar_cliente(p_cliente_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_clinica uuid;
begin
  if not public.tem_papel('admin') then
    raise exception 'Apenas administradores podem anonimizar clientes.' using errcode = '42501';
  end if;

  select clinica_id into v_clinica from public.clientes
   where id = p_cliente_id and clinica_id = public.auth_clinica_id() and anonimizado_em is null
   for update;
  if v_clinica is null then
    raise exception 'Cliente não encontrado.' using errcode = 'P0002';
  end if;

  delete from public.cliente_notas where cliente_id = p_cliente_id;
  delete from public.cliente_tags  where cliente_id = p_cliente_id;

  update public.clientes
     set nome = 'Cliente anonimizado',
         telefone_e164 = '+999' || lpad((floor(random() * 1e9))::bigint::text, 9, '0'),
         email = null,
         cpf_cifrado = null,
         cpf_hash = null,
         data_nascimento = null,
         origem = null,
         status = 'inativo',
         etapa_funil_id = null,
         marketing_opt_out = true,
         marketing_opt_out_em = coalesce(marketing_opt_out_em, now()),
         anonimizado_em = now()
   where id = p_cliente_id;

  insert into public.logs_auditoria (clinica_id, usuario_id, acao, tabela, registro_id)
  values (v_clinica, auth.uid(), 'EXCLUSAO_LGPD', 'clientes', p_cliente_id);
end $$;

revoke all on function public.anonimizar_cliente(uuid) from public;
revoke execute on function public.anonimizar_cliente(uuid) from anon;
grant execute on function public.anonimizar_cliente(uuid) to authenticated;


-- >>> 0010_agenda_tabelas.sql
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


-- >>> 0011_agenda_regras.sql
-- =====================================================================
-- 0011 · Regras da agenda (triggers e funções)
--
-- Camadas:
--   agenda_*           funções INTERNAS (recebem clinica_id). Só service_role executa;
--                      serão usadas pelo agente de IA e por jobs (Fases 4/5).
--   (sem prefixo)      funções PÚBLICAS para o painel: validam o papel do usuário logado
--                      e chamam as internas com a clínica dele.
--
-- Erros de negócio usam o código P0001 e mensagem em português (o app os exibe).
-- A trava final contra choque de horário são as exclusion constraints da 0010.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Triggers de agendamentos
-- ---------------------------------------------------------------------
create or replace function public.agendamentos_preparar()
returns trigger language plpgsql as $$
begin
  new.fim_ocupado := new.fim + make_interval(mins => new.intervalo_apos_min);
  return new;
end $$;

create trigger agendamentos_preparar_trg
  before insert or update on public.agendamentos
  for each row execute function public.agendamentos_preparar();

create or replace function public.agendamentos_transicao()
returns trigger language plpgsql as $$
declare
  v_ok boolean;
begin
  if tg_op = 'UPDATE' then
    -- Agendamento encerrado é imutável quanto a quem/quando/onde
    if old.status in ('concluido','faltou','cancelado')
       and (new.inicio <> old.inicio or new.fim <> old.fim or new.profissional_id <> old.profissional_id
            or new.cliente_id <> old.cliente_id or new.servico_id <> old.servico_id
            or new.sala_id is distinct from old.sala_id) then
      raise exception 'Agendamento % não pode mais ser alterado.', old.status;
    end if;

    if new.status <> old.status then
      v_ok := case old.status
          when 'pre_agendado'    then new.status in ('confirmado','cancelado','faltou')
          when 'confirmado'      then new.status in ('em_atendimento','faltou','cancelado')
          when 'em_atendimento'  then new.status in ('concluido','cancelado')
          else false end;
      if not v_ok then
        raise exception 'Transição de status inválida: % → %.', old.status, new.status;
      end if;
      case new.status
        when 'confirmado'     then new.confirmado_em := now(); new.expira_em := null;
        when 'em_atendimento' then new.iniciado_em := now();
        when 'concluido'      then new.concluido_em := now();
        when 'cancelado'      then new.cancelado_em := now(); new.expira_em := null;
        else null;
      end case;
    end if;
  end if;
  return new;
end $$;

create trigger agendamentos_transicao_trg
  before insert or update on public.agendamentos
  for each row execute function public.agendamentos_transicao();

-- ---------------------------------------------------------------------
-- Validação de um horário (usada por criar e remarcar)
-- ---------------------------------------------------------------------
create or replace function public.agenda_validar_horario(
  p_clinica uuid, p_profissional uuid, p_servico uuid, p_sala uuid,
  p_inicio timestamptz, p_fim timestamptz, p_ignorar_regras boolean
) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  cfg  public.config_agenda;
  tz   text;
begin
  select * into cfg from public.config_agenda where clinica_id = p_clinica;
  select fuso_horario into tz from public.clinicas where id = p_clinica;

  if not exists (select 1 from public.profissionais where id = p_profissional and clinica_id = p_clinica and ativo) then
    raise exception 'Profissional não encontrado ou inativo.';
  end if;
  if not exists (select 1 from public.servico_profissionais
                  where servico_id = p_servico and profissional_id = p_profissional and clinica_id = p_clinica) then
    raise exception 'Este profissional não atende o serviço escolhido.';
  end if;
  if p_sala is not null and not exists (select 1 from public.salas where id = p_sala and clinica_id = p_clinica and ativa) then
    raise exception 'Sala não encontrada ou inativa.';
  end if;

  if p_inicio < now() then
    raise exception 'Não é possível agendar no passado.';
  end if;

  if not p_ignorar_regras then
    if p_inicio < now() + make_interval(hours => cfg.antecedencia_min_horas) then
      raise exception 'Antecedência mínima de % hora(s) não respeitada.', cfg.antecedencia_min_horas;
    end if;
    if p_inicio > now() + make_interval(days => cfg.janela_max_dias) then
      raise exception 'Só é possível agendar até % dias à frente.', cfg.janela_max_dias;
    end if;
    -- precisa caber inteiro dentro de UM bloco do expediente (no fuso da clínica)
    if (p_inicio at time zone tz)::date <> (p_fim at time zone tz)::date
       or not exists (
         select 1 from public.horarios_trabalho h
          where h.profissional_id = p_profissional
            and h.dia_semana = extract(dow from (p_inicio at time zone tz))::int
            and (p_inicio at time zone tz)::time >= h.hora_inicio
            and (p_fim at time zone tz)::time <= h.hora_fim) then
      raise exception 'Horário fora do expediente do profissional.';
    end if;
  end if;

  -- Bloqueios valem sempre (inclusive em encaixe)
  if exists (
    select 1 from public.bloqueios b
     where b.clinica_id = p_clinica
       and ((b.profissional_id is null and b.sala_id is null)
            or b.profissional_id = p_profissional
            or (b.sala_id is not null and b.sala_id = p_sala))
       and tstzrange(b.inicio, b.fim, '[)') && tstzrange(p_inicio, p_fim, '[)')) then
    raise exception 'Horário bloqueado (folga, feriado ou bloqueio).';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Criar
-- ---------------------------------------------------------------------
create or replace function public.agenda_criar(
  p_clinica uuid, p_cliente uuid, p_servico uuid, p_profissional uuid, p_inicio timestamptz,
  p_sala uuid default null, p_origem text default 'painel', p_encaixe boolean default false,
  p_observacoes text default null, p_status text default null, p_criado_por uuid default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  s    public.servicos;
  cfg  public.config_agenda;
  v_fim timestamptz;
  v_status text;
  v_id uuid;
begin
  select * into s from public.servicos where id = p_servico and clinica_id = p_clinica and ativo;
  if not found then raise exception 'Serviço não encontrado ou inativo.'; end if;
  if not exists (select 1 from public.clientes where id = p_cliente and clinica_id = p_clinica and anonimizado_em is null) then
    raise exception 'Cliente não encontrado.';
  end if;
  select * into cfg from public.config_agenda where clinica_id = p_clinica;

  v_fim := p_inicio + make_interval(mins => s.duracao_min);
  perform public.agenda_validar_horario(p_clinica, p_profissional, p_servico, p_sala, p_inicio, v_fim, p_encaixe);

  v_status := coalesce(p_status, case when s.exige_sinal then 'pre_agendado' else 'confirmado' end);
  if v_status not in ('pre_agendado','confirmado') then
    raise exception 'Um agendamento novo só pode nascer pré-agendado ou confirmado.';
  end if;

  begin
    insert into public.agendamentos (
      clinica_id, cliente_id, profissional_id, servico_id, sala_id, inicio, fim, intervalo_apos_min,
      status, origem, encaixe, preco_centavos, observacoes, expira_em, criado_por, confirmado_em)
    values (
      p_clinica, p_cliente, p_profissional, p_servico, p_sala, p_inicio, v_fim, s.intervalo_apos_min,
      v_status, p_origem, p_encaixe, s.preco_centavos, p_observacoes,
      case when v_status = 'pre_agendado' and s.exige_sinal then now() + make_interval(hours => cfg.horas_expirar_sinal) end,
      p_criado_por,
      case when v_status = 'confirmado' then now() end)
    returning id into v_id;
  exception when exclusion_violation then
    raise exception 'Horário indisponível: já existe um agendamento neste período.';
  end;
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- Remarcar
-- ---------------------------------------------------------------------
create or replace function public.agenda_remarcar(
  p_clinica uuid, p_id uuid, p_novo_inicio timestamptz,
  p_profissional uuid default null, p_sala uuid default null, p_encaixe boolean default false
) returns void
language plpgsql security definer set search_path = public as $$
declare
  a    public.agendamentos;
  cfg  public.config_agenda;
  v_prof uuid;
  v_sala uuid;
  v_fim  timestamptz;
begin
  select * into a from public.agendamentos where id = p_id and clinica_id = p_clinica for update;
  if not found then raise exception 'Agendamento não encontrado.'; end if;
  if a.status not in ('pre_agendado','confirmado') then
    raise exception 'Só é possível remarcar agendamentos pré-agendados ou confirmados.';
  end if;
  select * into cfg from public.config_agenda where clinica_id = p_clinica;
  if not p_encaixe and a.remarcacoes >= cfg.limite_remarcacoes then
    raise exception 'Limite de % remarcação(ões) atingido.', cfg.limite_remarcacoes;
  end if;

  v_prof := coalesce(p_profissional, a.profissional_id);
  v_sala := coalesce(p_sala, a.sala_id);
  v_fim  := p_novo_inicio + (a.fim - a.inicio);
  perform public.agenda_validar_horario(p_clinica, v_prof, a.servico_id, v_sala, p_novo_inicio, v_fim, p_encaixe);

  begin
    update public.agendamentos
       set inicio = p_novo_inicio, fim = v_fim, profissional_id = v_prof, sala_id = v_sala,
           remarcacoes = remarcacoes + 1, encaixe = encaixe or p_encaixe
     where id = p_id;
  exception when exclusion_violation then
    raise exception 'Horário indisponível: já existe um agendamento neste período.';
  end;
end $$;

-- ---------------------------------------------------------------------
-- Cancelar / mudar status
-- ---------------------------------------------------------------------
create or replace function public.agenda_status(
  p_clinica uuid, p_id uuid, p_status text, p_motivo text default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_status not in ('confirmado','em_atendimento','concluido','faltou','cancelado') then
    raise exception 'Status inválido.';
  end if;
  update public.agendamentos
     set status = p_status,
         motivo_cancelamento = case when p_status = 'cancelado' then nullif(btrim(p_motivo), '') else motivo_cancelamento end
   where id = p_id and clinica_id = p_clinica;
  if not found then raise exception 'Agendamento não encontrado.'; end if;
end $$;

-- Libera pré-agendamentos cujo sinal não foi pago a tempo (job — Fases 4/5)
create or replace function public.agenda_liberar_expirados()
returns table (agendamento_id uuid, clinica_id uuid, cliente_id uuid)
language sql security definer set search_path = public as $$
  update public.agendamentos
     set status = 'cancelado', motivo_cancelamento = 'sinal_expirado'
   where status = 'pre_agendado' and expira_em is not null and expira_em < now()
  returning id, clinica_id, cliente_id
$$;

-- ---------------------------------------------------------------------
-- Horários disponíveis
-- ---------------------------------------------------------------------
create or replace function public.agenda_horarios(
  p_clinica uuid, p_servico uuid, p_profissional uuid, p_de date, p_ate date, p_limite integer default 100
) returns table (prof_id uuid, slot_inicio timestamptz, slot_fim timestamptz)
language sql stable security definer set search_path = public as $$
  with cfg as (select * from public.config_agenda where clinica_id = p_clinica),
  clin as (select fuso_horario as tz from public.clinicas where id = p_clinica),
  svc as (select duracao_min, intervalo_apos_min from public.servicos
           where id = p_servico and clinica_id = p_clinica and ativo),
  profs as (
    select p.id from public.profissionais p
      join public.servico_profissionais sp on sp.profissional_id = p.id and sp.servico_id = p_servico
     where p.clinica_id = p_clinica and p.ativo and (p_profissional is null or p.id = p_profissional)),
  dias as (
    select d::date as dia from generate_series(p_de, least(p_ate, p_de + 62), interval '1 day') d),
  blocos as (
    select pr.id as prof,
           ((dias.dia + h.hora_inicio) at time zone clin.tz) as b_ini,
           ((dias.dia + h.hora_fim)    at time zone clin.tz) as b_fim
      from dias
      join public.horarios_trabalho h on h.dia_semana = extract(dow from dias.dia)::int
      join profs pr on pr.id = h.profissional_id
      cross join clin),
  cands as (
    select b.prof, g as ini, g + make_interval(mins => svc.duracao_min) as fim
      from blocos b cross join svc cross join cfg,
      lateral generate_series(b.b_ini, b.b_fim - make_interval(mins => svc.duracao_min),
                              make_interval(mins => cfg.slot_min)) g)
  select c.prof, c.ini, c.fim
    from cands c cross join cfg cross join svc
   where c.ini >= now() + make_interval(hours => cfg.antecedencia_min_horas)
     and c.ini <= now() + make_interval(days => cfg.janela_max_dias)
     and not exists (
       select 1 from public.agendamentos a
        where a.profissional_id = c.prof and a.status not in ('cancelado','faltou')
          and tstzrange(a.inicio, a.fim_ocupado, '[)')
              && tstzrange(c.ini, c.fim + make_interval(mins => svc.intervalo_apos_min), '[)'))
     and not exists (
       select 1 from public.bloqueios b
        where b.clinica_id = p_clinica
          and ((b.profissional_id is null and b.sala_id is null) or b.profissional_id = c.prof)
          and tstzrange(b.inicio, b.fim, '[)') && tstzrange(c.ini, c.fim, '[)'))
   order by c.ini, c.prof
   limit least(p_limite, 500)
$$;

-- ---------------------------------------------------------------------
-- Funções PÚBLICAS do painel (papel do usuário logado)
-- ---------------------------------------------------------------------
create or replace function public.horarios_disponiveis(
  p_servico uuid, p_profissional uuid default null, p_de date default current_date,
  p_ate date default current_date + 7, p_limite integer default 100
) returns table (profissional_id uuid, inicio timestamptz, fim timestamptz)
language sql stable security definer set search_path = public as $$
  select prof_id, slot_inicio, slot_fim
    from public.agenda_horarios(public.auth_clinica_id(), p_servico, p_profissional, p_de, p_ate, p_limite)
   where public.auth_papel() is not null
$$;

create or replace function public.criar_agendamento(
  p_cliente uuid, p_servico uuid, p_profissional uuid, p_inicio timestamptz,
  p_sala uuid default null, p_encaixe boolean default false, p_observacoes text default null,
  p_status text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then
    raise exception 'Você não tem permissão para agendar.' using errcode = '42501';
  end if;
  return public.agenda_criar(public.auth_clinica_id(), p_cliente, p_servico, p_profissional, p_inicio,
                             p_sala, 'painel', p_encaixe, p_observacoes, p_status, auth.uid());
end $$;

create or replace function public.remarcar_agendamento(
  p_id uuid, p_novo_inicio timestamptz, p_profissional uuid default null,
  p_sala uuid default null, p_encaixe boolean default false
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then
    raise exception 'Você não tem permissão para remarcar.' using errcode = '42501';
  end if;
  perform public.agenda_remarcar(public.auth_clinica_id(), p_id, p_novo_inicio, p_profissional, p_sala, p_encaixe);
end $$;

create or replace function public.alterar_status_agendamento(
  p_id uuid, p_status text, p_motivo text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_prof uuid;
begin
  if public.tem_papel('admin','atendente') then
    null;
  elsif public.tem_papel('profissional') then
    -- profissional só mexe nos próprios atendimentos e só em etapas clínicas
    select profissional_id into v_prof from public.agendamentos
     where id = p_id and clinica_id = public.auth_clinica_id();
    if v_prof is null or v_prof <> public.meu_profissional_id() or p_status not in ('em_atendimento','concluido','faltou') then
      raise exception 'Você não tem permissão para alterar este agendamento.' using errcode = '42501';
    end if;
  else
    raise exception 'Você não tem permissão para alterar agendamentos.' using errcode = '42501';
  end if;
  perform public.agenda_status(public.auth_clinica_id(), p_id, p_status, p_motivo);
end $$;

-- Helper: profissional vinculado ao usuário logado
create or replace function public.meu_profissional_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.profissionais where usuario_id = auth.uid() and ativo
$$;

-- ---------------------------------------------------------------------
-- Privilégios de execução
-- ---------------------------------------------------------------------
revoke all on function
  public.agenda_validar_horario(uuid,uuid,uuid,uuid,timestamptz,timestamptz,boolean),
  public.agenda_criar(uuid,uuid,uuid,uuid,timestamptz,uuid,text,boolean,text,text,uuid),
  public.agenda_remarcar(uuid,uuid,timestamptz,uuid,uuid,boolean),
  public.agenda_status(uuid,uuid,text,text),
  public.agenda_liberar_expirados(),
  public.agenda_horarios(uuid,uuid,uuid,date,date,integer),
  public.horarios_disponiveis(uuid,uuid,date,date,integer),
  public.criar_agendamento(uuid,uuid,uuid,timestamptz,uuid,boolean,text,text),
  public.remarcar_agendamento(uuid,timestamptz,uuid,uuid,boolean),
  public.alterar_status_agendamento(uuid,text,text),
  public.meu_profissional_id()
  from public, anon, authenticated;

grant execute on function
  public.agenda_validar_horario(uuid,uuid,uuid,uuid,timestamptz,timestamptz,boolean),
  public.agenda_criar(uuid,uuid,uuid,uuid,timestamptz,uuid,text,boolean,text,text,uuid),
  public.agenda_remarcar(uuid,uuid,timestamptz,uuid,uuid,boolean),
  public.agenda_status(uuid,uuid,text,text),
  public.agenda_liberar_expirados(),
  public.agenda_horarios(uuid,uuid,uuid,date,date,integer)
  to service_role;

grant execute on function
  public.horarios_disponiveis(uuid,uuid,date,date,integer),
  public.criar_agendamento(uuid,uuid,uuid,timestamptz,uuid,boolean,text,text),
  public.remarcar_agendamento(uuid,timestamptz,uuid,uuid,boolean),
  public.alterar_status_agendamento(uuid,text,text),
  public.meu_profissional_id()
  to authenticated;


-- >>> 0012_agenda_rls.sql
-- =====================================================================
-- 0012 · RLS da agenda, auditoria e refinamento de acesso do profissional
--
--   config_agenda       ler: todos · escrever: admin
--   horarios_trabalho   ler: todos · escrever: admin
--   bloqueios           ler: todos · escrever: admin, atendente
--   agendamentos        ler: admin, atendente, financeiro (todos) e profissional (só os seus)
--                       escrever: SOMENTE pelas funções (criar/remarcar/alterar_status)
--   lista_espera        ler/escrever: admin, atendente
--
--   Profissional passa a ver apenas os clientes que atende (e as notas deles).
-- =====================================================================

alter table public.config_agenda      enable row level security;
alter table public.horarios_trabalho  enable row level security;
alter table public.bloqueios          enable row level security;
alter table public.agendamentos       enable row level security;
alter table public.lista_espera       enable row level security;

revoke all on public.config_agenda, public.horarios_trabalho, public.bloqueios,
              public.agendamentos, public.lista_espera from anon;
revoke insert, update, delete, truncate on public.agendamentos from authenticated;

-- Configuração e expediente
create policy config_agenda_ler on public.config_agenda for select to authenticated
  using (clinica_id = public.auth_clinica_id());
create policy config_agenda_atualizar on public.config_agenda for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

create policy horarios_trabalho_ler on public.horarios_trabalho for select to authenticated
  using (clinica_id = public.auth_clinica_id());
create policy horarios_trabalho_escrever on public.horarios_trabalho for all to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

create policy bloqueios_ler on public.bloqueios for select to authenticated
  using (clinica_id = public.auth_clinica_id());
create policy bloqueios_escrever on public.bloqueios for all to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

-- Agendamentos (leitura)
create policy agendamentos_ler on public.agendamentos for select to authenticated
  using (clinica_id = public.auth_clinica_id()
         and (public.tem_papel('admin','atendente','financeiro')
              or (public.tem_papel('profissional') and profissional_id = public.meu_profissional_id())));

-- Lista de espera
create policy lista_espera_todas on public.lista_espera for all to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

-- ---------------------------------------------------------------------
-- Profissional só enxerga os clientes que atende
-- ---------------------------------------------------------------------
drop policy clientes_ler on public.clientes;
create policy clientes_ler on public.clientes for select to authenticated
  using (clinica_id = public.auth_clinica_id()
         and (public.tem_papel('admin','atendente','financeiro')
              or (public.tem_papel('profissional')
                  and exists (select 1 from public.agendamentos a
                               where a.cliente_id = clientes.id
                                 and a.profissional_id = public.meu_profissional_id()))));

-- Notas: além do papel, o cliente precisa estar visível (herda a regra acima)
drop policy cliente_notas_ler on public.cliente_notas;
create policy cliente_notas_ler on public.cliente_notas for select to authenticated
  using (clinica_id = public.auth_clinica_id()
         and public.tem_papel('admin','atendente','profissional')
         and exists (select 1 from public.clientes c where c.id = cliente_notas.cliente_id));

drop policy cliente_notas_inserir on public.cliente_notas;
create policy cliente_notas_inserir on public.cliente_notas for insert to authenticated
  with check (clinica_id = public.auth_clinica_id()
              and public.tem_papel('admin','atendente','profissional')
              and autor_tipo = 'usuario' and autor_id = auth.uid()
              and exists (select 1 from public.clientes c where c.id = cliente_notas.cliente_id));

-- ---------------------------------------------------------------------
-- Auditoria (observações do agendamento ficam fora do log: podem conter dado pessoal)
-- ---------------------------------------------------------------------
create trigger agendamentos_audit after insert or update or delete on public.agendamentos
  for each row execute function public.audit_row();
create trigger bloqueios_audit after insert or update or delete on public.bloqueios
  for each row execute function public.audit_row();
create trigger horarios_trabalho_audit after insert or update or delete on public.horarios_trabalho
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------------
-- LGPD: a anonimização também limpa texto livre da agenda e a lista de espera
-- ---------------------------------------------------------------------
create or replace function public.anonimizar_cliente(p_cliente_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_clinica uuid;
begin
  if not public.tem_papel('admin') then
    raise exception 'Apenas administradores podem anonimizar clientes.' using errcode = '42501';
  end if;

  select clinica_id into v_clinica from public.clientes
   where id = p_cliente_id and clinica_id = public.auth_clinica_id() and anonimizado_em is null
   for update;
  if v_clinica is null then
    raise exception 'Cliente não encontrado.' using errcode = 'P0002';
  end if;

  delete from public.cliente_notas where cliente_id = p_cliente_id;
  delete from public.cliente_tags  where cliente_id = p_cliente_id;
  delete from public.lista_espera  where cliente_id = p_cliente_id;
  update public.agendamentos set observacoes = null where cliente_id = p_cliente_id;

  update public.clientes
     set nome = 'Cliente anonimizado',
         telefone_e164 = '+999' || lpad((floor(random() * 1e9))::bigint::text, 9, '0'),
         email = null, cpf_cifrado = null, cpf_hash = null, data_nascimento = null, origem = null,
         status = 'inativo', etapa_funil_id = null,
         marketing_opt_out = true,
         marketing_opt_out_em = coalesce(marketing_opt_out_em, now()),
         anonimizado_em = now()
   where id = p_cliente_id;

  insert into public.logs_auditoria (clinica_id, usuario_id, acao, tabela, registro_id)
  values (v_clinica, auth.uid(), 'EXCLUSAO_LGPD', 'clientes', p_cliente_id);
end $$;

revoke all on function public.anonimizar_cliente(uuid) from public, anon;
grant execute on function public.anonimizar_cliente(uuid) to authenticated;


-- >>> 0013_agenda_horarios_fn.sql
-- =====================================================================
-- 0013 · Salvar o expediente semanal de um profissional de forma atômica
-- p_blocos: [{"dia_semana":1,"hora_inicio":"08:00","hora_fim":"12:00"}, ...]
-- Substitui todos os blocos do profissional (tudo ou nada). Só admin.
-- =====================================================================
create or replace function public.salvar_horarios_profissional(p_profissional uuid, p_blocos jsonb)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid := public.auth_clinica_id();
  b jsonb;
begin
  if not public.tem_papel('admin') then
    raise exception 'Apenas administradores alteram o expediente.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profissionais where id = p_profissional and clinica_id = v_clinica) then
    raise exception 'Profissional não encontrado.';
  end if;
  if jsonb_typeof(p_blocos) <> 'array' then
    raise exception 'Formato de horários inválido.';
  end if;

  delete from public.horarios_trabalho where profissional_id = p_profissional and clinica_id = v_clinica;

  for b in select * from jsonb_array_elements(p_blocos) loop
    begin
      insert into public.horarios_trabalho (clinica_id, profissional_id, dia_semana, hora_inicio, hora_fim)
      values (v_clinica, p_profissional, (b->>'dia_semana')::smallint, (b->>'hora_inicio')::time, (b->>'hora_fim')::time);
    exception
      when exclusion_violation then
        raise exception 'Há blocos de horário sobrepostos no mesmo dia.';
      when check_violation then
        raise exception 'O horário final deve ser depois do inicial.';
    end;
  end loop;
end $$;

revoke all on function public.salvar_horarios_profissional(uuid, jsonb) from public, anon;
grant execute on function public.salvar_horarios_profissional(uuid, jsonb) to authenticated;



-- >>> 0014_whatsapp_config.sql
-- =====================================================================
-- 0014 · Configuração do WhatsApp (uazapiGO)
-- =====================================================================
-- Uma linha por clínica. Guarda o token da instância CIFRADO (AES-256-GCM no app)
-- e o segredo da URL do webhook (hash para busca + valor cifrado para reexibir).
--
-- Esta tabela NÃO é acessível pelo navegador: RLS ligada, sem nenhuma política para
-- authenticated e sem grants. Só o servidor (service_role), depois de validar que o
-- usuário é admin, lê e escreve — sempre filtrando pela clínica do próprio perfil.
-- =====================================================================

create table public.whatsapp_config (
  clinica_id             uuid primary key references public.clinicas(id) on delete cascade,
  servidor_url           text not null,                       -- https://xxx.uazapi.com
  token_cifrado          text not null,                       -- token da instância (cifrado)
  webhook_segredo_hash   text unique,                         -- sha256 (hex) do segredo da URL
  webhook_segredo_cifrado text,
  webhook_url_base       text,                                -- URL pública do sistema (ex.: https://app.suaclinica.com.br)
  webhook_ativo          boolean not null default false,
  status                 text not null default 'desconectado'
                           check (status in ('desconectado','conectando','conectado','hibernado')),
  numero                 text,                                -- só dígitos (jid.user)
  nome_perfil            text,
  ultimo_evento_em       timestamptz,                         -- último webhook recebido
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (servidor_url ~ '^https://'),
  check ((webhook_segredo_hash is null) = (webhook_segredo_cifrado is null))
);

create trigger whatsapp_config_updated_at before update on public.whatsapp_config
  for each row execute function public.set_updated_at();

alter table public.whatsapp_config enable row level security;
revoke all on public.whatsapp_config from anon, authenticated;

-- >>> 0015_lembretes.sql
-- =====================================================================
-- 0015 · Lembretes automáticos (módulo 8)
-- =====================================================================
-- Fila de envio no próprio Postgres: um job por (agendamento, horário).
--   * Trigger em agendamentos cria/recalcula/apaga os jobs pendentes.
--   * lembretes_reservar() entrega os devidos com FOR UPDATE SKIP LOCKED e marca
--     'enviando' — entrega AT-MOST-ONCE: nada é reenviado sozinho (lembrete duplicado
--     é pior que lembrete perdido); falhas ficam visíveis para reenvio manual.
--   * Respostas do cliente (1 confirmar · 2 remarcar · 3 cancelar) chegam pelo webhook
--     da uazapi e são aplicadas por lembretes_processar_resposta().
-- =====================================================================

create table public.config_lembretes (
  clinica_id         uuid primary key references public.clinicas(id) on delete cascade,
  ativo              boolean not null default false,          -- só liga depois de conectar o WhatsApp
  silencioso_inicio  time not null default '21:00',
  silencioso_fim     time not null default '07:00',
  pesquisa_dias      integer check (pesquisa_dias between 0 and 90),   -- null = sem pesquisa de satisfação
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create trigger config_lembretes_updated_at before update on public.config_lembretes
  for each row execute function public.set_updated_at();

create table public.regras_lembrete (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references public.clinicas(id) on delete cascade,
  servico_id       uuid,                                       -- null = toda a clínica
  antecedencia_min integer not null check (antecedencia_min between 5 and 10080),
  ativo            boolean not null default true,
  created_at       timestamptz not null default now(),
  unique (id, clinica_id),
  foreign key (servico_id, clinica_id) references public.servicos(id, clinica_id) on delete cascade
);
create unique index regras_lembrete_uq on public.regras_lembrete
  (clinica_id, coalesce(servico_id, '00000000-0000-0000-0000-000000000000'::uuid), antecedencia_min);

create table public.templates_mensagem (
  id          uuid primary key default gen_random_uuid(),
  clinica_id  uuid not null references public.clinicas(id) on delete cascade,
  tipo        text not null check (tipo in ('lembrete','pesquisa')),
  corpo       text not null check (length(btrim(corpo)) > 0 and length(corpo) <= 1000),
  ativo       boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (clinica_id, tipo)
);
create trigger templates_mensagem_updated_at before update on public.templates_mensagem
  for each row execute function public.set_updated_at();

create table public.lembretes (
  id              uuid primary key default gen_random_uuid(),
  clinica_id      uuid not null references public.clinicas(id) on delete cascade,
  agendamento_id  uuid not null,
  cliente_id      uuid not null,
  tipo            text not null default 'lembrete' check (tipo in ('lembrete','pesquisa')),
  regra_id        uuid references public.regras_lembrete(id) on delete set null,
  enviar_em       timestamptz not null,
  status          text not null default 'pendente'
                  check (status in ('pendente','enviando','enviado','falhou','ignorado')),
  tentativas      integer not null default 0,
  reservado_em    timestamptz,
  enviado_em      timestamptz,
  mensagem_id     text,
  erro            text,
  resposta        text check (resposta in ('confirmou','remarcar','cancelou','nota','superada')),  -- superada: outro lembrete da mesma consulta já foi respondido
  resposta_em     timestamptz,
  resposta_nota   smallint check (resposta_nota between 0 and 10),
  resolvido_em    timestamptz,                                 -- pendência "remarcar" tratada pela recepção
  resolvido_por   uuid references public.usuarios(id),
  created_at      timestamptz not null default now(),
  foreign key (agendamento_id, clinica_id) references public.agendamentos(id, clinica_id) on delete cascade,
  foreign key (cliente_id, clinica_id)     references public.clientes(id, clinica_id)
);
create unique index lembretes_uq on public.lembretes (agendamento_id, tipo, enviar_em);
create index lembretes_devidos_idx on public.lembretes (enviar_em) where status = 'pendente';
create index lembretes_clinica_idx on public.lembretes (clinica_id, enviar_em desc);
create index lembretes_cliente_idx on public.lembretes (cliente_id, enviado_em desc);

-- ---------------------------------------------------------------------
-- Provisionamento por clínica (config + regras 24h/2h + modelos)
-- ---------------------------------------------------------------------
create or replace function public.provisionar_lembretes_clinica(p_clinica uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.config_lembretes (clinica_id) values (p_clinica) on conflict do nothing;
  insert into public.regras_lembrete (clinica_id, antecedencia_min)
    values (p_clinica, 1440), (p_clinica, 120) on conflict do nothing;
  insert into public.templates_mensagem (clinica_id, tipo, corpo) values
    (p_clinica, 'lembrete',
     E'Olá, {nome_cliente}! Lembrete da sua consulta:\n*{servico}* com {profissional}\n📅 {data} às {hora}\n📍 {endereco}\n{orientacoes_preparo}\n\nResponda *1* para confirmar, *2* para remarcar ou *3* para cancelar.'),
    (p_clinica, 'pesquisa',
     E'Olá, {nome_cliente}! Como foi o seu atendimento de {servico}? Responda com uma nota de 0 a 10. Obrigado!')
  on conflict do nothing;
end $$;

create or replace function public.provisionar_lembretes_trg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.provisionar_lembretes_clinica(new.id);
  return new;
end $$;
create trigger clinicas_lembretes after insert on public.clinicas
  for each row execute function public.provisionar_lembretes_trg();

select public.provisionar_lembretes_clinica(id) from public.clinicas;

-- ---------------------------------------------------------------------
-- Horário silencioso (no fuso da clínica). 'antecipar' = último horário permitido
-- ANTES da janela; 'postergar' = primeiro horário permitido DEPOIS dela.
-- ---------------------------------------------------------------------
create or replace function public.lembretes_ajustar(
  p_tz text, p_quando timestamptz, p_ini time, p_fim time, p_modo text
) returns timestamptz language plpgsql stable set search_path = public as $$
declare
  v_local timestamp := p_quando at time zone p_tz;
  v_hora  time := v_local::time;
  v_dia   date := v_local::date;
  v_quieto boolean;
begin
  if p_ini = p_fim then return p_quando; end if;   -- sem janela silenciosa
  v_quieto := case when p_ini > p_fim then (v_hora >= p_ini or v_hora < p_fim)
                   else (v_hora >= p_ini and v_hora < p_fim) end;
  if not v_quieto then return p_quando; end if;
  if p_modo = 'antecipar' then
    if p_ini > p_fim and v_hora < p_fim then v_dia := v_dia - 1; end if;
    return (v_dia + p_ini) at time zone p_tz;
  end if;
  if p_ini > p_fim and v_hora >= p_ini then v_dia := v_dia + 1; end if;
  return (v_dia + p_fim) at time zone p_tz;
end $$;

-- ---------------------------------------------------------------------
-- Geração/recálculo dos jobs de um agendamento
-- ---------------------------------------------------------------------
create or replace function public.lembretes_gerar(p_agendamento uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  a public.agendamentos;
  cfg public.config_lembretes;
  v_tz text;
  v_tem_servico boolean;
  r record;
  v_quando timestamptz;
begin
  select * into a from public.agendamentos where id = p_agendamento;
  if not found then return; end if;

  -- recalcular = apagar os pendentes e recriar (os já enviados ficam como histórico)
  delete from public.lembretes where agendamento_id = a.id and tipo = 'lembrete' and status = 'pendente';

  select * into cfg from public.config_lembretes where clinica_id = a.clinica_id;
  if not found or not cfg.ativo then return; end if;
  if a.status not in ('pre_agendado','confirmado') or a.inicio <= now() then return; end if;

  select fuso_horario into v_tz from public.clinicas where id = a.clinica_id;
  -- regras do serviço têm prioridade; sem elas, valem as da clínica
  select exists (select 1 from public.regras_lembrete
                  where clinica_id = a.clinica_id and servico_id = a.servico_id and ativo)
    into v_tem_servico;

  for r in
    select id, antecedencia_min from public.regras_lembrete
     where clinica_id = a.clinica_id and ativo
       and (case when v_tem_servico then servico_id = a.servico_id else servico_id is null end)
  loop
    v_quando := public.lembretes_ajustar(
      v_tz, a.inicio - make_interval(mins => r.antecedencia_min),
      cfg.silencioso_inicio, cfg.silencioso_fim, 'antecipar');
    -- se o horário (já ajustado) passou, o lembrete não é enviado atrasado
    if v_quando > now() and v_quando < a.inicio then
      insert into public.lembretes (clinica_id, agendamento_id, cliente_id, tipo, regra_id, enviar_em)
        values (a.clinica_id, a.id, a.cliente_id, 'lembrete', r.id, v_quando)
        on conflict do nothing;
    end if;
  end loop;
end $$;

create or replace function public.agendamentos_lembretes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  cfg public.config_lembretes;
  v_tz text;
begin
  if new.status in ('cancelado','faltou','concluido') then
    delete from public.lembretes where agendamento_id = new.id and tipo = 'lembrete' and status = 'pendente';
    if new.status = 'concluido' and (tg_op = 'INSERT' or old.status <> 'concluido') then
      select * into cfg from public.config_lembretes where clinica_id = new.clinica_id;
      if found and cfg.ativo and cfg.pesquisa_dias is not null then
        select fuso_horario into v_tz from public.clinicas where id = new.clinica_id;
        insert into public.lembretes (clinica_id, agendamento_id, cliente_id, tipo, enviar_em)
          values (new.clinica_id, new.id, new.cliente_id, 'pesquisa',
                  public.lembretes_ajustar(v_tz, now() + make_interval(days => cfg.pesquisa_dias),
                                           cfg.silencioso_inicio, cfg.silencioso_fim, 'postergar'))
          on conflict do nothing;
      end if;
    end if;
  else
    perform public.lembretes_gerar(new.id);
  end if;
  return new;
end $$;

create trigger agendamentos_lembretes_trg
  after insert or update of inicio, status on public.agendamentos
  for each row execute function public.agendamentos_lembretes();

-- Regras/configuração mudaram: recalcula os jobs de toda a clínica (futuros)
create or replace function public.lembretes_recalcular(p_clinica uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_n integer := 0;
begin
  for v_id in select id from public.agendamentos
               where clinica_id = p_clinica and inicio > now() and status in ('pre_agendado','confirmado')
  loop
    perform public.lembretes_gerar(v_id);
    v_n := v_n + 1;
  end loop;
  -- sem configuração ativa, nada fica pendente
  delete from public.lembretes l using public.config_lembretes c
   where c.clinica_id = l.clinica_id and not c.ativo and l.clinica_id = p_clinica and l.status = 'pendente';
  return v_n;
end $$;

-- Jobs para os agendamentos que já existem
select public.lembretes_gerar(id) from public.agendamentos
 where inicio > now() and status in ('pre_agendado','confirmado');

-- ---------------------------------------------------------------------
-- Reserva dos jobs devidos (service_role)
-- ---------------------------------------------------------------------
create or replace function public.lembretes_reservar(p_limite integer default 20)
returns table (
  id uuid, clinica_id uuid, tipo text, agendamento_id uuid, telefone text, nome_cliente text,
  servico text, profissional text, inicio timestamptz, fuso text, endereco jsonb,
  orientacoes text, corpo text
)
language plpgsql security definer set search_path = public as $$
begin
  -- travados em 'enviando' (processo caiu no meio): NÃO reenvia; fica como falha visível
  update public.lembretes l set status = 'falhou', erro = 'interrompido'
   where l.status = 'enviando' and l.reservado_em < now() - interval '10 minutes';

  -- descarta o que não deve mais ser enviado
  update public.lembretes l set status = 'ignorado',
         erro = case
           when cl.anonimizado_em is not null then 'cliente_anonimizado'
           when (select c2.concedido from public.consentimentos c2
                  where c2.cliente_id = l.cliente_id and c2.tipo = 'whatsapp'
                  order by c2.created_at desc limit 1) = false then 'sem_consentimento_whatsapp'
           else 'consulta_invalida_ou_atrasada' end
    from public.agendamentos a, public.clientes cl
   where a.id = l.agendamento_id and cl.id = l.cliente_id
     and l.status = 'pendente' and l.enviar_em <= now()
     and (   (l.tipo = 'lembrete' and (a.status not in ('pre_agendado','confirmado') or a.inicio < now() + interval '15 minutes'))
          or (l.tipo = 'pesquisa' and a.status <> 'concluido')
          or l.enviar_em < now() - interval '1 day'
          or cl.anonimizado_em is not null
          or (select c2.concedido from public.consentimentos c2
               where c2.cliente_id = l.cliente_id and c2.tipo = 'whatsapp'
               order by c2.created_at desc limit 1) = false);

  return query
  with cand as (
    select l.id from public.lembretes l
      join public.config_lembretes cfg on cfg.clinica_id = l.clinica_id and cfg.ativo
     where l.status = 'pendente' and l.enviar_em <= now()
       and exists (select 1 from public.whatsapp_config w where w.clinica_id = l.clinica_id)
     order by l.enviar_em
     limit greatest(p_limite, 0)
     for update of l skip locked
  ), marcados as (
    update public.lembretes l
       set status = 'enviando', tentativas = l.tentativas + 1, reservado_em = now()
      from cand where l.id = cand.id
    returning l.*
  )
  select m.id, m.clinica_id, m.tipo, m.agendamento_id, c.telefone_e164, c.nome, s.nome, p.nome,
         a.inicio, cl.fuso_horario, cl.endereco, s.orientacoes_preparo, t.corpo
    from marcados m
    join public.agendamentos a on a.id = m.agendamento_id
    join public.clientes c on c.id = m.cliente_id
    join public.servicos s on s.id = a.servico_id
    join public.profissionais p on p.id = a.profissional_id
    join public.clinicas cl on cl.id = m.clinica_id
    left join public.templates_mensagem t on t.clinica_id = m.clinica_id and t.tipo = m.tipo and t.ativo;
end $$;

create or replace function public.lembretes_marcar(
  p_id uuid, p_ok boolean, p_erro text default null, p_mensagem_id text default null
) returns void language sql security definer set search_path = public as $$
  update public.lembretes
     set status = case when p_ok then 'enviado' else 'falhou' end,
         enviado_em = case when p_ok then now() else enviado_em end,
         mensagem_id = p_mensagem_id,
         erro = left(p_erro, 300)
   where id = p_id and status = 'enviando'
$$;

-- ---------------------------------------------------------------------
-- Resposta do cliente (service_role). p_acao: confirmar | remarcar | cancelar | nota
-- ---------------------------------------------------------------------
create or replace function public.lembretes_processar_resposta(
  p_clinica uuid, p_telefones text[], p_acao text, p_nota integer default null
) returns table (resultado text, agendamento_id uuid, nome_cliente text, inicio timestamptz, fuso text)
language plpgsql security definer set search_path = public as $$
declare
  c public.clientes;
  l public.lembretes;
  a public.agendamentos;
  v_tz text;
begin
  select * into c from public.clientes
   where clinica_id = p_clinica and telefone_e164 = any (p_telefones) and anonimizado_em is null
   limit 1;
  if not found then return query select 'cliente_nao_encontrado'::text, null::uuid, null::text, null::timestamptz, null::text; return; end if;
  select fuso_horario into v_tz from public.clinicas where id = p_clinica;

  if p_acao = 'nota' then
    select * into l from public.lembretes x
     where x.cliente_id = c.id and x.tipo = 'pesquisa' and x.status = 'enviado' and x.resposta is null
       and x.enviado_em > now() - interval '7 days'
     order by x.enviado_em desc limit 1 for update;
    if not found or p_nota is null or p_nota not between 0 and 10 then
      return query select 'sem_pesquisa'::text, null::uuid, c.nome, null::timestamptz, v_tz; return;
    end if;
    update public.lembretes set resposta = 'nota', resposta_nota = p_nota, resposta_em = now() where id = l.id;
    return query select 'nota_registrada'::text, l.agendamento_id, c.nome, null::timestamptz, v_tz; return;
  end if;

  if p_acao not in ('confirmar','remarcar','cancelar') then
    return query select 'acao_invalida'::text, null::uuid, c.nome, null::timestamptz, v_tz; return;
  end if;

  select x.* into l from public.lembretes x
    join public.agendamentos ag on ag.id = x.agendamento_id
   where x.cliente_id = c.id and x.tipo = 'lembrete' and x.status = 'enviado' and x.resposta is null
     and x.enviado_em > now() - interval '48 hours'
     and ag.inicio > now() and ag.status in ('pre_agendado','confirmado')
   order by x.enviado_em desc limit 1 for update of x;
  if not found then
    return query select 'sem_lembrete'::text, null::uuid, c.nome, null::timestamptz, v_tz; return;
  end if;
  select * into a from public.agendamentos where id = l.agendamento_id;

  if p_acao = 'confirmar' then
    if a.status = 'confirmado' then
      update public.lembretes set resposta = 'confirmou', resposta_em = now() where id = l.id;
      update public.lembretes lx set resposta = 'superada', resposta_em = now()
       where lx.agendamento_id = a.id and lx.tipo = 'lembrete' and lx.id <> l.id and lx.status = 'enviado' and lx.resposta is null;
      return query select 'ja_confirmado'::text, a.id, c.nome, a.inicio, v_tz; return;
    end if;
    -- a resposta NÃO substitui o sinal: pré-agendamento aguardando pagamento não confirma
    if a.expira_em is not null then
      return query select 'sinal_pendente'::text, a.id, c.nome, a.inicio, v_tz; return;
    end if;
    perform public.agenda_status(p_clinica, a.id, 'confirmado', null);
    update public.lembretes set resposta = 'confirmou', resposta_em = now() where id = l.id;
    update public.lembretes lx set resposta = 'superada', resposta_em = now()
     where lx.agendamento_id = a.id and lx.tipo = 'lembrete' and lx.id <> l.id and lx.status = 'enviado' and lx.resposta is null;
    return query select 'confirmado'::text, a.id, c.nome, a.inicio, v_tz; return;
  elsif p_acao = 'cancelar' then
    perform public.agenda_status(p_clinica, a.id, 'cancelado', 'cancelado_pelo_cliente');
    update public.lembretes set resposta = 'cancelou', resposta_em = now() where id = l.id;
    update public.lembretes lx set resposta = 'superada', resposta_em = now()
     where lx.agendamento_id = a.id and lx.tipo = 'lembrete' and lx.id <> l.id and lx.status = 'enviado' and lx.resposta is null;
    return query select 'cancelado'::text, a.id, c.nome, a.inicio, v_tz; return;
  else
    update public.lembretes set resposta = 'remarcar', resposta_em = now() where id = l.id;
    update public.lembretes lx set resposta = 'superada', resposta_em = now()
     where lx.agendamento_id = a.id and lx.tipo = 'lembrete' and lx.id <> l.id and lx.status = 'enviado' and lx.resposta is null;
    return query select 'remarcar'::text, a.id, c.nome, a.inicio, v_tz; return;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Funções para o painel (validam o papel do usuário logado)
-- ---------------------------------------------------------------------
create or replace function public.reenviar_lembrete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  l public.lembretes;
  a public.agendamentos;
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.'; end if;
  select * into l from public.lembretes where id = p_id and clinica_id = public.auth_clinica_id() for update;
  if not found then raise exception 'Lembrete não encontrado.'; end if;
  if l.status not in ('falhou','ignorado','enviado') then
    raise exception 'Só é possível reenviar lembretes enviados, ignorados ou com falha.';
  end if;
  select * into a from public.agendamentos where id = l.agendamento_id;
  if l.tipo = 'lembrete' and (a.status not in ('pre_agendado','confirmado') or a.inicio <= now()) then
    raise exception 'A consulta já passou ou foi encerrada: não há o que lembrar.';
  end if;
  -- novo job (o antigo continua como histórico); enviar_em diferente respeita a unicidade
  insert into public.lembretes (clinica_id, agendamento_id, cliente_id, tipo, regra_id, enviar_em)
    values (l.clinica_id, l.agendamento_id, l.cliente_id, l.tipo, l.regra_id, now());
end $$;

create or replace function public.resolver_pendencia_lembrete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.'; end if;
  update public.lembretes set resolvido_em = now(), resolvido_por = auth.uid()
   where id = p_id and clinica_id = public.auth_clinica_id() and resposta = 'remarcar' and resolvido_em is null;
  if not found then raise exception 'Pendência não encontrada.'; end if;
end $$;

create or replace function public.recalcular_lembretes()
returns integer language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin') then raise exception 'Sem permissão.'; end if;
  return public.lembretes_recalcular(public.auth_clinica_id());
end $$;

-- ---------------------------------------------------------------------
-- Relatório: taxa de confirmação e faltas (RLS do chamador via SECURITY INVOKER)
-- ---------------------------------------------------------------------
create or replace function public.relatorio_confirmacao(p_de date, p_ate date)
returns table (servico_id uuid, servico text, profissional_id uuid, profissional text,
               total bigint, confirmados bigint, concluidos bigint, faltas bigint, cancelados bigint)
language sql stable security invoker set search_path = public as $$
  select s.id, s.nome, p.id, p.nome,
         count(*),
         count(*) filter (where a.status in ('confirmado','em_atendimento','concluido') or a.confirmado_em is not null),
         count(*) filter (where a.status = 'concluido'),
         count(*) filter (where a.status = 'faltou'),
         count(*) filter (where a.status = 'cancelado')
    from public.agendamentos a
    join public.servicos s on s.id = a.servico_id
    join public.profissionais p on p.id = a.profissional_id
    cross join (select fuso_horario as tz from public.clinicas where id = public.auth_clinica_id()) c
   where a.inicio >= (p_de::timestamp at time zone c.tz)
     and a.inicio <  ((p_ate + 1)::timestamp at time zone c.tz)
   group by s.id, s.nome, p.id, p.nome
   order by s.nome, p.nome
$$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.config_lembretes enable row level security;
alter table public.regras_lembrete  enable row level security;
alter table public.templates_mensagem enable row level security;
alter table public.lembretes        enable row level security;
revoke all on public.config_lembretes, public.regras_lembrete, public.templates_mensagem, public.lembretes from anon;
revoke insert, update, delete, truncate on public.lembretes from authenticated;

create policy config_lembretes_ler on public.config_lembretes for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy config_lembretes_atualizar on public.config_lembretes for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

create policy regras_lembrete_ler on public.regras_lembrete for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy regras_lembrete_escrever on public.regras_lembrete for all to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

create policy templates_mensagem_ler on public.templates_mensagem for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy templates_mensagem_escrever on public.templates_mensagem for all to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

create policy lembretes_ler on public.lembretes for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

-- Funções internas: só service_role
revoke execute on function
  public.provisionar_lembretes_clinica(uuid), public.provisionar_lembretes_trg(),
  public.lembretes_ajustar(text,timestamptz,time,time,text), public.lembretes_gerar(uuid),
  public.agendamentos_lembretes(), public.lembretes_recalcular(uuid),
  public.lembretes_reservar(integer), public.lembretes_marcar(uuid,boolean,text,text),
  public.lembretes_processar_resposta(uuid,text[],text,integer)
  from public, anon, authenticated;
grant execute on function
  public.lembretes_ajustar(text,timestamptz,time,time,text), public.lembretes_gerar(uuid),
  public.lembretes_recalcular(uuid), public.lembretes_reservar(integer),
  public.lembretes_marcar(uuid,boolean,text,text),
  public.lembretes_processar_resposta(uuid,text[],text,integer)
  to service_role;

-- Funções do painel: autenticados (anon nunca)
revoke execute on function public.reenviar_lembrete(uuid), public.resolver_pendencia_lembrete(uuid),
  public.recalcular_lembretes(), public.relatorio_confirmacao(date,date) from public, anon;
grant execute on function public.reenviar_lembrete(uuid), public.resolver_pendencia_lembrete(uuid),
  public.recalcular_lembretes(), public.relatorio_confirmacao(date,date) to authenticated;

-- ===== 0016_crm.sql =====
-- =====================================================================
-- 0016 · CRM: funil automático, campanhas segmentadas e relatórios
-- =====================================================================
-- Regras de marketing (LGPD):
--   * só recebe campanha quem tem consentimento de MARKETING vigente (o último registro do tipo
--     'marketing' em `consentimentos` é concedido=true) E não pediu opt-out;
--   * a elegibilidade é recalculada no momento do envio (opt-out/revogação depois de iniciar valem);
--   * resposta "SAIR" ativa o opt-out e grava a revogação no registro append-only de consentimentos;
--   * limite diário por clínica e horário silencioso (reaproveita config_lembretes) para reduzir
--     o risco de bloqueio do número (a uazapi não é a API oficial do WhatsApp).
-- =====================================================================

alter table public.config_lembretes
  add column limite_campanha_diario integer not null default 50
  check (limite_campanha_diario between 1 and 1000);

-- ---------------------------------------------------------------------
-- Funil automático: agendou -> "agendado"; concluiu -> "compareceu"/"recorrente"
-- (nunca rebaixa quem já está mais adiante; "perdido" volta ao fluxo ao agendar)
-- ---------------------------------------------------------------------
create or replace function public.funil_mover(p_clinica uuid, p_cliente uuid, p_destino text, p_origens text[])
returns void language sql security definer set search_path = public as $$
  update public.clientes c
     set etapa_funil_id = d.id
    from public.etapas_funil d
   where d.clinica_id = p_clinica and d.slug = p_destino
     and c.id = p_cliente and c.clinica_id = p_clinica
     and c.etapa_funil_id is distinct from d.id
     and (c.etapa_funil_id is null
          or exists (select 1 from public.etapas_funil o where o.id = c.etapa_funil_id and o.slug = any (p_origens)))
$$;

create or replace function public.agendamentos_funil()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_concluidos integer;
begin
  if new.status in ('pre_agendado','confirmado') and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    perform public.funil_mover(new.clinica_id, new.cliente_id, 'agendado', array['novo','em_conversa','perdido']);
  elsif new.status = 'concluido' and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    select count(*) into v_concluidos from public.agendamentos
     where cliente_id = new.cliente_id and clinica_id = new.clinica_id and status = 'concluido';
    if v_concluidos >= 2 then
      perform public.funil_mover(new.clinica_id, new.cliente_id, 'recorrente', array['novo','em_conversa','agendado','compareceu','perdido']);
    else
      perform public.funil_mover(new.clinica_id, new.cliente_id, 'compareceu', array['novo','em_conversa','agendado','perdido']);
    end if;
    update public.clientes set status = 'ativo' where id = new.cliente_id and clinica_id = new.clinica_id and status = 'lead';
  end if;
  return new;
end $$;

create trigger agendamentos_funil_trg
  after insert or update of status on public.agendamentos
  for each row execute function public.agendamentos_funil();

-- ---------------------------------------------------------------------
-- Campanhas
-- ---------------------------------------------------------------------
create table public.campanhas (
  id             uuid primary key default gen_random_uuid(),
  clinica_id     uuid not null references public.clinicas(id) on delete cascade,
  nome           text not null check (length(btrim(nome)) between 1 and 120),
  tipo           text not null check (tipo in ('aniversario','retorno','reativacao','avulsa')),
  mensagem       text not null check (length(btrim(mensagem)) between 1 and 900),
  segmento       jsonb not null default '{}'::jsonb,
  status         text not null default 'rascunho' check (status in ('rascunho','enviando','concluida','cancelada')),
  agendada_para  timestamptz,
  total          integer not null default 0,
  criada_por     uuid references public.usuarios(id),
  iniciada_em    timestamptz,
  concluida_em   timestamptz,
  created_at     timestamptz not null default now(),
  unique (id, clinica_id)
);
create index campanhas_clinica_idx on public.campanhas (clinica_id, created_at desc);

create table public.campanha_destinatarios (
  id           uuid primary key default gen_random_uuid(),
  clinica_id   uuid not null references public.clinicas(id) on delete cascade,
  campanha_id  uuid not null,
  cliente_id   uuid not null,
  status       text not null default 'pendente' check (status in ('pendente','enviando','enviado','falhou','ignorado')),
  reservado_em timestamptz,
  enviado_em   timestamptz,
  mensagem_id  text,
  erro         text,
  unique (campanha_id, cliente_id),
  foreign key (campanha_id, clinica_id) references public.campanhas(id, clinica_id) on delete cascade,
  foreign key (cliente_id, clinica_id)  references public.clientes(id, clinica_id)
);
create index campanha_dest_fila_idx on public.campanha_destinatarios (campanha_id) where status = 'pendente';
create index campanha_dest_envio_idx on public.campanha_destinatarios (clinica_id, enviado_em);

-- Público do segmento + motivo de inelegibilidade (null = pode receber)
create or replace function public.campanha_publico(p_clinica uuid, p_segmento jsonb)
returns table (cliente_id uuid, motivo text)
language plpgsql stable security definer set search_path = public as $$
declare
  v_tz    text;
  v_tags  uuid[] := array(select jsonb_array_elements_text(coalesce(p_segmento->'tag_ids', '[]'::jsonb))::uuid);
  v_status text := nullif(p_segmento->>'status', '');
  v_dias  integer := nullif(p_segmento->>'dias_sem_visita', '')::integer;
  v_aniv  text := nullif(p_segmento->>'aniversario', '');
begin
  select fuso_horario into v_tz from public.clinicas where id = p_clinica;
  return query
  select c.id,
         case when c.marketing_opt_out then 'opt_out'
              when coalesce((select k.concedido from public.consentimentos k
                              where k.cliente_id = c.id and k.tipo = 'marketing'
                              order by k.created_at desc limit 1), false) = false then 'sem_consentimento_marketing'
         end
    from public.clientes c
   where c.clinica_id = p_clinica and c.anonimizado_em is null
     and (v_status is null or c.status = v_status)
     and (cardinality(v_tags) = 0 or exists (select 1 from public.cliente_tags ct where ct.cliente_id = c.id and ct.tag_id = any (v_tags)))
     and (v_dias is null or (
           (select max(a.inicio) from public.agendamentos a where a.cliente_id = c.id and a.status = 'concluido') < now() - make_interval(days => v_dias)
           and not exists (select 1 from public.agendamentos a where a.cliente_id = c.id and a.status in ('pre_agendado','confirmado') and a.inicio > now())))
     and (v_aniv is null or c.data_nascimento is not null and (
           (v_aniv = 'hoje' and to_char(c.data_nascimento, 'MMDD') = to_char(now() at time zone v_tz, 'MMDD'))
        or (v_aniv = 'mes'  and extract(month from c.data_nascimento) = extract(month from (now() at time zone v_tz)))));
end $$;

-- Prévia para o painel (só contagens)
create or replace function public.previa_campanha(p_segmento jsonb)
returns table (total bigint, elegiveis bigint, opt_out bigint, sem_consentimento bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.'; end if;
  return query
  select count(*), count(*) filter (where p.motivo is null),
         count(*) filter (where p.motivo = 'opt_out'),
         count(*) filter (where p.motivo = 'sem_consentimento_marketing')
    from public.campanha_publico(public.auth_clinica_id(), p_segmento) p;
end $$;

create or replace function public.iniciar_campanha(p_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  c public.campanhas;
  v_n integer;
begin
  if not public.tem_papel('admin') then raise exception 'Sem permissão.'; end if;
  select * into c from public.campanhas where id = p_id and clinica_id = public.auth_clinica_id() for update;
  if not found then raise exception 'Campanha não encontrada.'; end if;
  if c.status <> 'rascunho' then raise exception 'Só campanhas em rascunho podem ser iniciadas.'; end if;
  if not exists (select 1 from public.whatsapp_config where clinica_id = c.clinica_id) then
    raise exception 'Conecte o WhatsApp antes de iniciar uma campanha.';
  end if;
  insert into public.campanha_destinatarios (clinica_id, campanha_id, cliente_id)
    select c.clinica_id, c.id, p.cliente_id from public.campanha_publico(c.clinica_id, c.segmento) p
     where p.motivo is null
     limit 2000;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'Nenhum cliente elegível (é preciso consentimento de marketing e não ter pedido opt-out).'; end if;
  update public.campanhas set status = 'enviando', total = v_n, iniciada_em = now() where id = c.id;
  return v_n;
end $$;

create or replace function public.cancelar_campanha(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin') then raise exception 'Sem permissão.'; end if;
  update public.campanhas set status = 'cancelada', concluida_em = now()
   where id = p_id and clinica_id = public.auth_clinica_id() and status in ('rascunho','enviando');
  if not found then raise exception 'Campanha não encontrada ou já encerrada.'; end if;
  update public.campanha_destinatarios set status = 'ignorado', erro = 'campanha_cancelada'
   where campanha_id = p_id and status = 'pendente';
end $$;

-- Reserva destinatários devidos (service_role). Recalcula a elegibilidade a cada envio.
create or replace function public.campanhas_reservar(p_limite integer default 10)
returns table (destinatario_id uuid, clinica uuid, telefone text, nome_cliente text, mensagem text)
language plpgsql security definer set search_path = public as $$
declare
  v_clin record;
  v_ids uuid[] := '{}';
  v_lote uuid[];
  v_resta integer := greatest(p_limite, 0);
  v_usados integer;
  v_pode integer;
  v_tz text;
begin
  -- travados em 'enviando': não reenvia (mesma política dos lembretes)
  update public.campanha_destinatarios set status = 'falhou', erro = 'interrompido'
   where status = 'enviando' and reservado_em < now() - interval '10 minutes';

  -- (a elegibilidade é recalculada por clínica dentro do laço abaixo)
  update public.campanha_destinatarios d set status = 'ignorado', erro = 'cliente_anonimizado'
    from public.clientes c
   where c.id = d.cliente_id and d.status = 'pendente' and c.anonimizado_em is not null;

  for v_clin in
    select distinct d.clinica_id
      from public.campanha_destinatarios d
      join public.campanhas ca on ca.id = d.campanha_id and ca.status = 'enviando'
                              and (ca.agendada_para is null or ca.agendada_para <= now())
     where d.status = 'pendente'
       and exists (select 1 from public.whatsapp_config w where w.clinica_id = d.clinica_id)
  loop
    exit when v_resta <= 0;
    -- quem deixou de ser elegível desde o início da campanha (opt-out, revogação) não recebe
    update public.campanha_destinatarios d set status = 'ignorado', erro = p.motivo
      from public.campanha_publico(v_clin.clinica_id, '{}'::jsonb) p
     where d.clinica_id = v_clin.clinica_id and d.status = 'pendente' and p.cliente_id = d.cliente_id and p.motivo is not null;
    select fuso_horario into v_tz from public.clinicas where id = v_clin.clinica_id;
    -- horário silencioso
    if exists (select 1 from public.config_lembretes l
                where l.clinica_id = v_clin.clinica_id
                  and public.lembretes_ajustar(v_tz, now(), l.silencioso_inicio, l.silencioso_fim, 'postergar') <> now()) then
      continue;
    end if;
    select count(*) into v_usados from public.campanha_destinatarios d
     where d.clinica_id = v_clin.clinica_id and (d.status = 'enviando' or d.enviado_em > now() - interval '24 hours');
    select least(v_resta, greatest(coalesce((select l.limite_campanha_diario from public.config_lembretes l where l.clinica_id = v_clin.clinica_id), 50) - v_usados, 0))
      into v_pode;
    if v_pode <= 0 then continue; end if;

    select coalesce(array_agg(x.id), '{}') into v_lote from (
      select d.id from public.campanha_destinatarios d
        join public.campanhas ca on ca.id = d.campanha_id and ca.status = 'enviando'
                                and (ca.agendada_para is null or ca.agendada_para <= now())
       where d.clinica_id = v_clin.clinica_id and d.status = 'pendente'
       order by d.id limit v_pode for update of d skip locked) x;
    v_ids := v_ids || v_lote;
    v_resta := v_resta - coalesce(cardinality(v_lote), 0);
  end loop;

  update public.campanha_destinatarios set status = 'enviando', reservado_em = now() where id = any (v_ids);

  -- encerra campanhas sem nada a enviar
  update public.campanhas ca set status = 'concluida', concluida_em = now()
   where ca.status = 'enviando'
     and not exists (select 1 from public.campanha_destinatarios d where d.campanha_id = ca.id and d.status in ('pendente','enviando'));

  return query
  select d.id, d.clinica_id, c.telefone_e164, c.nome, ca.mensagem
    from public.campanha_destinatarios d
    join public.campanhas ca on ca.id = d.campanha_id
    join public.clientes c on c.id = d.cliente_id
   where d.id = any (v_ids);
end $$;

create or replace function public.campanhas_marcar(p_id uuid, p_ok boolean, p_erro text default null, p_mensagem_id text default null)
returns void language sql security definer set search_path = public as $$
  update public.campanha_destinatarios
     set status = case when p_ok then 'enviado' else 'falhou' end,
         enviado_em = case when p_ok then now() else enviado_em end,
         mensagem_id = p_mensagem_id, erro = left(p_erro, 300)
   where id = p_id and status = 'enviando'
$$;

-- "SAIR": opt-out + revogação registrada (append-only). Devolve quantos clientes foram afetados.
create or replace function public.registrar_optout_marketing(p_clinica uuid, p_telefones text[])
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_n integer := 0;
  r record;
begin
  for r in select id from public.clientes
            where clinica_id = p_clinica and telefone_e164 = any (p_telefones) and anonimizado_em is null and not marketing_opt_out
  loop
    update public.clientes set marketing_opt_out = true, marketing_opt_out_em = now() where id = r.id;
    insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal)
      values (p_clinica, r.id, 'marketing', false, 'opt-out-whatsapp', 'whatsapp');
    v_n := v_n + 1;
  end loop;
  update public.campanha_destinatarios d set status = 'ignorado', erro = 'opt_out'
    from public.clientes c
   where c.id = d.cliente_id and c.clinica_id = p_clinica and c.telefone_e164 = any (p_telefones) and d.status = 'pendente';
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- Relatórios (SECURITY INVOKER: a RLS do usuário que consulta é que vale)
-- ---------------------------------------------------------------------
create or replace function public.relatorio_funil()
returns table (etapa_id uuid, slug text, nome text, ordem integer, cor text, total bigint)
language sql stable security invoker set search_path = public as $$
  select e.id, e.slug, e.nome, e.ordem, e.cor, count(c.id)
    from public.etapas_funil e
    left join public.clientes c on c.etapa_funil_id = e.id and c.anonimizado_em is null
   group by e.id, e.slug, e.nome, e.ordem, e.cor
   order by e.ordem
$$;

create or replace function public.relatorio_origem(p_de date, p_ate date)
returns table (origem text, total bigint)
language sql stable security invoker set search_path = public as $$
  select coalesce(nullif(btrim(c.origem), ''), 'Não informada'), count(*)
    from public.clientes c
    cross join (select fuso_horario as tz from public.clinicas where id = public.auth_clinica_id()) z
   where c.anonimizado_em is null
     and c.created_at >= (p_de::timestamp at time zone z.tz)
     and c.created_at <  ((p_ate + 1)::timestamp at time zone z.tz)
   group by 1 order by 2 desc, 1
$$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.campanhas enable row level security;
alter table public.campanha_destinatarios enable row level security;
revoke all on public.campanhas, public.campanha_destinatarios from anon;
revoke insert, update, delete, truncate on public.campanha_destinatarios from authenticated;

create policy campanhas_ler on public.campanhas for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy campanhas_escrever on public.campanhas for insert to authenticated
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin') and status = 'rascunho');
create policy campanhas_editar on public.campanhas for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin') and status = 'rascunho')
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin') and status = 'rascunho');
create policy campanhas_excluir on public.campanhas for delete to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin') and status = 'rascunho');
create policy campanha_dest_ler on public.campanha_destinatarios for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

-- Internas: só service_role
revoke execute on function
  public.funil_mover(uuid,uuid,text,text[]), public.agendamentos_funil(),
  public.campanha_publico(uuid,jsonb), public.campanhas_reservar(integer),
  public.campanhas_marcar(uuid,boolean,text,text), public.registrar_optout_marketing(uuid,text[])
  from public, anon, authenticated;
grant execute on function
  public.campanhas_reservar(integer), public.campanhas_marcar(uuid,boolean,text,text),
  public.registrar_optout_marketing(uuid,text[]), public.campanha_publico(uuid,jsonb)
  to service_role;

-- Painel: autenticados (anon nunca)
revoke execute on function public.previa_campanha(jsonb), public.iniciar_campanha(uuid), public.cancelar_campanha(uuid),
  public.relatorio_funil(), public.relatorio_origem(date,date) from public, anon;
grant execute on function public.previa_campanha(jsonb), public.iniciar_campanha(uuid), public.cancelar_campanha(uuid),
  public.relatorio_funil(), public.relatorio_origem(date,date) to authenticated;

-- ===== 0017_google_agenda.sql =====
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

-- ===== 0018_whatsapp_direto.sql =====
-- =====================================================================
-- 0018 · WhatsApp conectado DIRETO ao sistema (sem API de terceiros)
-- =====================================================================
-- O próprio servidor se conecta como "aparelho conectado" (WhatsApp Web, multi-dispositivo).
-- Saem o endereço/token da uazapi e o webhook; entra a sessão do aparelho, cifrada pelo app.
-- As duas tabelas continuam invisíveis para o navegador (RLS sem políticas, sem grants).
-- =====================================================================

alter table public.whatsapp_config
  drop column servidor_url,
  drop column token_cifrado,
  drop column webhook_segredo_hash,
  drop column webhook_segredo_cifrado,
  drop column webhook_url_base,
  drop column webhook_ativo;
alter table public.whatsapp_config
  add column pareado boolean not null default false;   -- há sessão válida: reconectar quando o servidor iniciar
update public.whatsapp_config set status = 'desconectado', numero = null, nome_perfil = null;

-- Credenciais e chaves de criptografia do aparelho (quem tem isto lê e envia como a clínica!)
create table public.whatsapp_sessao (
  clinica_id    uuid not null references public.clinicas(id) on delete cascade,
  chave         text not null,                          -- 'creds' ou '<tipo>:<id>'
  valor_cifrado text not null,                          -- AES-256-GCM (aplicação)
  updated_at    timestamptz not null default now(),
  primary key (clinica_id, chave)
);
create trigger whatsapp_sessao_updated_at before update on public.whatsapp_sessao
  for each row execute function public.set_updated_at();
alter table public.whatsapp_sessao enable row level security;
revoke all on public.whatsapp_sessao from anon, authenticated;

-- ---------------------------------------------------------------------
-- Lembretes e campanhas só saem da fila com o WhatsApp CONECTADO. Antes bastava haver
-- configuração: com o aparelho fora do ar, cada envio viraria "falhou" sem chance de sair depois.
-- ---------------------------------------------------------------------
do $$
declare
  f record;
  v_novo text;
begin
  for f in select * from (values
      ('public.lembretes_reservar(integer)', 'w.clinica_id = l.clinica_id)', 'w.clinica_id = l.clinica_id and w.status = ''conectado'')'),
      ('public.campanhas_reservar(integer)', 'w.clinica_id = d.clinica_id)', 'w.clinica_id = d.clinica_id and w.status = ''conectado'')')
    ) as t(assinatura, de, para)
  loop
    v_novo := replace(pg_get_functiondef(f.assinatura::regprocedure), f.de, f.para);
    if position(f.para in v_novo) = 0 then raise exception 'Trecho esperado não encontrado em %', f.assinatura; end if;
    execute v_novo;
  end loop;
end $$;

-- ===== 0019_conversas_agente.sql =====
-- =====================================================================
-- 0019 · Conversas do WhatsApp (caixa de entrada) e agente de IA
-- =====================================================================
--   * Uma conversa por cliente. Quem escreve pela primeira vez vira lead no funil.
--   * O texto é CIFRADO pelo app (pode conter dado de saúde) e fica FORA da auditoria
--     (o log é imutável; a anonimização precisa conseguir apagar tudo).
--   * modo 'bot' = o agente responde; 'humano' = só a equipe. Quando alguém da equipe responde
--     (pelo painel ou pelo celular), o agente para na hora.
--   * A fila do agente vive na própria conversa: cada mensagem nova aumenta `versao`; a resposta
--     só é liberada se nada mudou enquanto a IA pensava. Liberada uma vez, nunca é reenviada.
--   * As funções agente_* recebem a CONVERSA e deduzem clínica e cliente dela: o modelo não
--     consegue mexer na consulta de outra pessoa.
-- =====================================================================

create table public.config_agente (
  clinica_id       uuid primary key references public.clinicas(id) on delete cascade,
  ativo            boolean not null default false,
  nome             text not null default 'Aura' check (length(btrim(nome)) between 1 and 40),
  instrucoes       text not null default '' check (length(instrucoes) <= 6000),
  pode_agendar     boolean not null default true,
  limite_diario    integer not null default 40 check (limite_diario between 1 and 200),  -- respostas por conversa em 24 h
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create trigger config_agente_updated_at before update on public.config_agente
  for each row execute function public.set_updated_at();
insert into public.config_agente (clinica_id) select id from public.clinicas;

create or replace function public.provisionar_config_agente()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.config_agente (clinica_id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger clinicas_config_agente after insert on public.clinicas
  for each row execute function public.provisionar_config_agente();

create table public.conversas (
  id                  uuid primary key default gen_random_uuid(),
  clinica_id          uuid not null references public.clinicas(id) on delete cascade,
  cliente_id          uuid not null,
  jid                 text check (jid ~ '^[0-9]+@(s\.whatsapp\.net|lid)$'),   -- endereço de resposta; null = usar o telefone do cadastro
  modo                text not null default 'bot' check (modo in ('bot','humano')),
  status              text not null default 'aberta' check (status in ('aberta','encerrada')),
  responsavel_id      uuid references public.usuarios(id) on delete set null,
  motivo_transbordo   text,
  nao_lidas           integer not null default 0 check (nao_lidas >= 0),
  ultima_mensagem_em  timestamptz not null default now(),
  versao              integer not null default 0,
  bot_pendente_em     timestamptz,                       -- quando o agente deve responder
  bot_reservado_em    timestamptz,
  bot_reserva         uuid,
  bot_tentativas      integer not null default 0,
  created_at          timestamptz not null default now(),
  unique (id, clinica_id),
  unique (clinica_id, cliente_id),
  foreign key (cliente_id, clinica_id) references public.clientes(id, clinica_id) on delete cascade
);
create unique index conversas_jid_uq on public.conversas (clinica_id, jid) where jid is not null;
create index conversas_lista_idx on public.conversas (clinica_id, status, ultima_mensagem_em desc);
create index conversas_fila_idx on public.conversas (bot_pendente_em) where bot_pendente_em is not null;

create table public.mensagens (
  id             uuid primary key default gen_random_uuid(),
  clinica_id     uuid not null,
  conversa_id    uuid not null,
  provedor_id    text,                                   -- id da mensagem no WhatsApp
  autor          text not null check (autor in ('cliente','bot','usuario','celular','sistema')),
  autor_id       uuid references public.usuarios(id) on delete set null,
  tipo           text not null default 'texto' check (tipo in ('texto','midia')),
  texto_cifrado  text not null,
  status         text not null check (status in ('recebida','enviando','enviada','falhou')),
  erro           text,
  created_at     timestamptz not null default now(),
  foreign key (conversa_id, clinica_id) references public.conversas(id, clinica_id) on delete cascade
);
create unique index mensagens_provedor_uq on public.mensagens (conversa_id, provedor_id) where provedor_id is not null;
create index mensagens_conversa_idx on public.mensagens (conversa_id, created_at desc);
create index mensagens_bot_idx on public.mensagens (clinica_id, created_at) where autor = 'bot';

-- ---------------------------------------------------------------------
-- Entrada: registra a mensagem (cria lead/conversa se preciso). Repetida -> nova = false.
-- p_telefones: variantes do número; a PRIMEIRA é usada no cadastro do lead.
-- p_do_celular: a equipe escreveu pelo aparelho. Só é registrada se a conversa já existir,
-- para que conversas particulares do dono do número nunca entrem no CRM.
-- ---------------------------------------------------------------------
create or replace function public.conversa_receber(
  p_clinica uuid, p_jid text, p_telefones text[], p_nome text, p_provedor_id text,
  p_texto_cifrado text, p_tipo text, p_do_celular boolean, p_quando timestamptz
) returns table (conversa_id uuid, nova boolean)
language plpgsql security definer set search_path = public as $$
declare
  v_conv public.conversas;
  v_cliente uuid;
  v_msg uuid;
  -- o WhatsApp informa só até o segundo: mensagem recente usa o relógio do banco, para não
  -- aparecer antes de uma resposta enviada no mesmo segundo. As atrasadas mantêm a hora original.
  v_quando timestamptz := case when p_quando > now() - interval '2 minutes' then clock_timestamp() else p_quando end;
begin
  -- uma mensagem por vez por clínica: duas primeiras mensagens simultâneas não criam dois leads
  perform pg_advisory_xact_lock(hashtextextended('conversa:' || p_clinica::text, 0));

  select * into v_conv from public.conversas where clinica_id = p_clinica and jid = p_jid;
  if not found then
    select id into v_cliente from public.clientes
     where clinica_id = p_clinica and telefone_e164 = any (p_telefones) and anonimizado_em is null
     order by array_position(p_telefones, telefone_e164) limit 1;
    if v_cliente is not null then
      select * into v_conv from public.conversas where clinica_id = p_clinica and cliente_id = v_cliente;
    end if;
    if v_conv.id is null then
      if p_do_celular or (v_cliente is null and coalesce(cardinality(p_telefones), 0) = 0) then return; end if;
      if v_cliente is null then
        insert into public.clientes (clinica_id, nome, telefone_e164, origem, status, etapa_funil_id)
          values (p_clinica, coalesce(nullif(left(btrim(p_nome), 80), ''), 'Contato do WhatsApp'), p_telefones[1], 'WhatsApp', 'lead',
                  (select id from public.etapas_funil where clinica_id = p_clinica and slug = 'novo'))
          returning id into v_cliente;
        insert into public.cliente_tags (clinica_id, cliente_id, tag_id)
          select p_clinica, v_cliente, t.id from public.tags t where t.clinica_id = p_clinica and t.nome = 'Origem: WhatsApp';
      end if;
      insert into public.conversas (clinica_id, cliente_id, jid) values (p_clinica, v_cliente, p_jid) returning * into v_conv;
    else
      update public.conversas set jid = p_jid where id = v_conv.id;
    end if;
  end if;

  insert into public.mensagens (clinica_id, conversa_id, provedor_id, autor, tipo, texto_cifrado, status, created_at)
    values (p_clinica, v_conv.id, p_provedor_id, case when p_do_celular then 'celular' else 'cliente' end, p_tipo,
            p_texto_cifrado, case when p_do_celular then 'enviada' else 'recebida' end, v_quando)
    on conflict do nothing returning id into v_msg;
  if v_msg is null then return query select v_conv.id, false; return; end if;

  if p_do_celular then
    update public.conversas set modo = 'humano', status = 'aberta', motivo_transbordo = null, nao_lidas = 0, versao = versao + 1,
           bot_pendente_em = null, ultima_mensagem_em = greatest(ultima_mensagem_em, v_quando)
     where id = v_conv.id;
    perform public.funil_mover(p_clinica, v_conv.cliente_id, 'em_conversa', array['novo']);
  else
    -- conversa encerrada que volta a falar recomeça com o agente
    update public.conversas set modo = case when status = 'encerrada' then 'bot' else modo end,
           responsavel_id = case when status = 'encerrada' then null else responsavel_id end,
           status = 'aberta', nao_lidas = nao_lidas + 1, versao = versao + 1,
           ultima_mensagem_em = greatest(ultima_mensagem_em, v_quando)
     where id = v_conv.id;
  end if;
  return query select v_conv.id, true;
end $$;

-- Resposta automática já enviada pelo sistema (confirmação de lembrete, SAIR...)
create or replace function public.conversa_registrar_sistema(p_conversa uuid, p_texto_cifrado text, p_provedor_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.mensagens (clinica_id, conversa_id, provedor_id, autor, texto_cifrado, status)
    select clinica_id, id, p_provedor_id, 'sistema', p_texto_cifrado, 'enviada' from public.conversas where id = p_conversa;
  update public.conversas set nao_lidas = greatest(nao_lidas - 1, 0), ultima_mensagem_em = now() where id = p_conversa;
end $$;

create or replace function public.mensagem_marcar(p_id uuid, p_ok boolean, p_provedor_id text default null, p_erro text default null)
returns void language sql security definer set search_path = public as $$
  update public.mensagens set status = case when p_ok then 'enviada' else 'falhou' end,
         provedor_id = coalesce(p_provedor_id, provedor_id), erro = left(p_erro, 300)
   where id = p_id and status = 'enviando'
$$;

-- ---------------------------------------------------------------------
-- Fila do agente
-- ---------------------------------------------------------------------
-- O atraso junta mensagens picadas ("oi" / "tudo bem?" / "quero marcar") em uma só resposta.
create or replace function public.conversa_bot_agendar(p_conversa uuid, p_atraso_seg integer default 5)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.conversas c set bot_pendente_em = now() + make_interval(secs => p_atraso_seg), bot_tentativas = 0
   where c.id = p_conversa and c.modo = 'bot' and c.status = 'aberta'
     and exists (select 1 from public.config_agente a where a.clinica_id = c.clinica_id and a.ativo);
  return found;
end $$;

create or replace function public.conversa_bot_reservar(p_conversa uuid default null, p_limite integer default 5)
returns table (conversa_id uuid, clinica_id uuid, cliente_id uuid, reserva uuid, versao integer, tentativas integer, respostas_hoje bigint, limite_diario integer)
language plpgsql security definer set search_path = public as $$
begin
  -- pergunta esperando há mais de 1 h (servidor ou WhatsApp fora do ar): melhor uma pessoa responder
  update public.conversas c set modo = 'humano', motivo_transbordo = 'O assistente não conseguiu responder a tempo.', bot_pendente_em = null
   where c.bot_pendente_em < now() - interval '1 hour';

  return query
  with cand as (
    select c.id from public.conversas c
      join public.config_agente a on a.clinica_id = c.clinica_id and a.ativo
      join public.whatsapp_config w on w.clinica_id = c.clinica_id and w.status = 'conectado'
     where c.bot_pendente_em <= now() and c.modo = 'bot' and c.status = 'aberta'
       and (p_conversa is null or c.id = p_conversa)
       and (c.bot_reservado_em is null or c.bot_reservado_em < now() - interval '3 minutes')
     order by c.bot_pendente_em limit greatest(p_limite, 0)
     for update of c skip locked
  )
  update public.conversas c
     set bot_reservado_em = now(), bot_reserva = gen_random_uuid(), bot_tentativas = c.bot_tentativas + 1
    from cand, public.config_agente a
   where c.id = cand.id and a.clinica_id = c.clinica_id
  returning c.id, c.clinica_id, c.cliente_id, c.bot_reserva, c.versao, c.bot_tentativas,
            (select count(*) from public.mensagens m where m.conversa_id = c.id and m.autor = 'bot' and m.created_at > now() - interval '24 hours'),
            a.limite_diario;
end $$;

-- Última checagem antes de enviar. Devolve o id da mensagem a enviar, ou null se a resposta ficou
-- velha (chegou mensagem nova, a equipe assumiu...). p_motivo preenchido = passa para a equipe.
create or replace function public.conversa_bot_liberar(p_conversa uuid, p_reserva uuid, p_versao integer, p_texto_cifrado text, p_motivo text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.conversas;
  v_msg uuid;
begin
  select * into c from public.conversas where id = p_conversa for update;
  if not found or c.bot_reserva is distinct from p_reserva then return null; end if;
  if c.modo <> 'bot' or c.status <> 'aberta' or c.versao <> p_versao then
    update public.conversas set bot_reserva = null, bot_reservado_em = null where id = c.id;
    return null;
  end if;
  insert into public.mensagens (clinica_id, conversa_id, autor, texto_cifrado, status)
    values (c.clinica_id, c.id, 'bot', p_texto_cifrado, 'enviando') returning id into v_msg;
  update public.conversas
     set bot_reserva = null, bot_reservado_em = null, bot_pendente_em = null, bot_tentativas = 0, ultima_mensagem_em = now(),
         modo = case when p_motivo is null then 'bot' else 'humano' end,
         motivo_transbordo = left(p_motivo, 300),
         nao_lidas = case when p_motivo is null then 0 else greatest(nao_lidas, 1) end
   where id = c.id;
  perform public.funil_mover(c.clinica_id, c.cliente_id, 'em_conversa', array['novo']);
  return v_msg;
end $$;

-- A resposta do agente não saiu: a equipe precisa ver
create or replace function public.conversa_transferir(p_conversa uuid, p_motivo text)
returns void language sql security definer set search_path = public as $$
  update public.conversas set modo = 'humano', motivo_transbordo = left(p_motivo, 300), nao_lidas = greatest(nao_lidas, 1),
         bot_pendente_em = null, bot_reserva = null, bot_reservado_em = null where id = p_conversa
$$;

-- ---------------------------------------------------------------------
-- Ferramentas do agente (service_role). Clínica e cliente vêm SEMPRE da conversa.
-- ---------------------------------------------------------------------
create or replace function public.agente_agendar(p_conversa uuid, p_servico uuid, p_profissional uuid, p_inicio timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.conversas;
  v_dia date;
begin
  -- a equipe pode ter assumido enquanto a IA pensava: aí o agente não mexe mais na agenda
  select * into c from public.conversas where id = p_conversa and modo = 'bot' and status = 'aberta' for share;
  if not found then raise exception 'A equipe assumiu esta conversa.'; end if;
  -- ainda não há cobrança: o pré-agendamento expiraria sozinho e o cliente perderia o horário
  if exists (select 1 from public.servicos where id = p_servico and clinica_id = c.clinica_id and exige_sinal) then
    raise exception 'Este serviço exige sinal: transfira para a equipe concluir o agendamento.';
  end if;
  if (select count(*) from public.agendamentos where cliente_id = c.cliente_id and inicio > now() and status in ('pre_agendado','confirmado')) >= 5 then
    raise exception 'O cliente já tem muitas consultas futuras: transfira para a equipe.';
  end if;
  select (p_inicio at time zone fuso_horario)::date into v_dia from public.clinicas where id = c.clinica_id;
  if not exists (select 1 from public.agenda_horarios(c.clinica_id, p_servico, p_profissional, v_dia, v_dia, 500) h where h.slot_inicio = p_inicio) then
    raise exception 'Horário indisponível. Consulte os horários livres novamente.';
  end if;
  return public.agenda_criar(c.clinica_id, c.cliente_id, p_servico, p_profissional, p_inicio, null, 'agente');
end $$;

create or replace function public.agente_consulta_do_cliente(p_conversa uuid, p_agendamento uuid)
returns public.agendamentos language plpgsql stable security definer set search_path = public as $$
declare
  a public.agendamentos;
begin
  select ag.* into a from public.agendamentos ag join public.conversas c on c.cliente_id = ag.cliente_id and c.clinica_id = ag.clinica_id
   where c.id = p_conversa and c.modo = 'bot' and c.status = 'aberta' and ag.id = p_agendamento and ag.status in ('pre_agendado','confirmado') and ag.inicio > now();
  if not found then raise exception 'Consulta futura não encontrada para este cliente.'; end if;
  return a;
end $$;

create or replace function public.agente_remarcar(p_conversa uuid, p_agendamento uuid, p_inicio timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare
  a public.agendamentos := public.agente_consulta_do_cliente(p_conversa, p_agendamento);
begin
  if a.status = 'pre_agendado' and a.expira_em is not null then
    raise exception 'Consulta aguardando pagamento do sinal: transfira para a equipe.';
  end if;
  perform public.agenda_remarcar(a.clinica_id, a.id, p_inicio);
end $$;

create or replace function public.agente_mudar_status(p_conversa uuid, p_agendamento uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare
  a public.agendamentos := public.agente_consulta_do_cliente(p_conversa, p_agendamento);
begin
  if p_status = 'cancelado' then
    perform public.agenda_status(a.clinica_id, a.id, 'cancelado', 'cancelado_pelo_cliente');
  elsif p_status = 'confirmado' then
    if a.status = 'confirmado' then return; end if;
    if a.expira_em is not null then raise exception 'Consulta aguardando pagamento do sinal: transfira para a equipe.'; end if;
    perform public.agenda_status(a.clinica_id, a.id, 'confirmado', null);
  else
    raise exception 'Ação não permitida.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Respostas curtas (1/2/3, sim, nota) só valem para o lembrete se ele foi a ÚLTIMA coisa dita ao
-- cliente. Se o assistente ou a equipe escreveu depois ("Confirma sexta às 10h?"), o "sim" é
-- para essa pergunta, e não pode confirmar ou cancelar a consulta do lembrete.
-- ---------------------------------------------------------------------
create or replace function public.conversa_seguiu_depois(p_clinica uuid, p_cliente uuid, p_quando timestamptz)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.mensagens m join public.conversas cv on cv.id = m.conversa_id
     where cv.clinica_id = p_clinica and cv.cliente_id = p_cliente
       and m.autor in ('bot','usuario','celular') and m.status <> 'falhou' and m.created_at > p_quando)
$$;
revoke execute on function public.conversa_seguiu_depois(uuid,uuid,timestamptz) from public, anon, authenticated;

do $$
declare
  v_def text := pg_get_functiondef('public.lembretes_processar_resposta(uuid,text[],text,integer)'::regprocedure);
  v_trecho text;
begin
  foreach v_trecho in array array['x.enviado_em > now() - interval ''7 days''', 'x.enviado_em > now() - interval ''48 hours'''] loop
    if position(v_trecho in v_def) = 0 then raise exception 'Trecho esperado não encontrado em lembretes_processar_resposta'; end if;
    v_def := replace(v_def, v_trecho, v_trecho || ' and not public.conversa_seguiu_depois(p_clinica, c.id, x.enviado_em)');
  end loop;
  execute v_def;
end $$;

-- ---------------------------------------------------------------------
-- Painel (admin e atendente)
-- ---------------------------------------------------------------------
create or replace function public.conversa_abrir(p_cliente uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.' using errcode = '42501'; end if;
  if not exists (select 1 from public.clientes where id = p_cliente and clinica_id = public.auth_clinica_id() and anonimizado_em is null) then
    raise exception 'Cliente não encontrado.';
  end if;
  insert into public.conversas (clinica_id, cliente_id, modo, responsavel_id)
    values (public.auth_clinica_id(), p_cliente, 'humano', auth.uid()) on conflict (clinica_id, cliente_id) do nothing;
  select id into v_id from public.conversas where cliente_id = p_cliente and clinica_id = public.auth_clinica_id();
  return v_id;
end $$;

create or replace function public.conversa_responder(p_id uuid, p_texto_cifrado text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.conversas;
  v_msg uuid;
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.' using errcode = '42501'; end if;
  update public.conversas set modo = 'humano', status = 'aberta', responsavel_id = auth.uid(), motivo_transbordo = null, nao_lidas = 0,
         versao = versao + 1, bot_pendente_em = null, ultima_mensagem_em = now()
   where id = p_id and clinica_id = public.auth_clinica_id() returning * into c;
  if not found then raise exception 'Conversa não encontrada.'; end if;
  insert into public.mensagens (clinica_id, conversa_id, autor, autor_id, texto_cifrado, status)
    values (c.clinica_id, c.id, 'usuario', auth.uid(), p_texto_cifrado, 'enviando') returning id into v_msg;
  perform public.funil_mover(c.clinica_id, c.cliente_id, 'em_conversa', array['novo']);
  return v_msg;
end $$;

create or replace function public.conversa_acao(p_id uuid, p_acao text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.' using errcode = '42501'; end if;
  if p_acao = 'ler' then
    update public.conversas set nao_lidas = 0 where id = p_id and clinica_id = public.auth_clinica_id();
  elsif p_acao = 'assumir' then
    update public.conversas set modo = 'humano', status = 'aberta', responsavel_id = auth.uid(), motivo_transbordo = null, versao = versao + 1, bot_pendente_em = null
     where id = p_id and clinica_id = public.auth_clinica_id();
  elsif p_acao = 'devolver' then
    update public.conversas set modo = 'bot', status = 'aberta', responsavel_id = null, motivo_transbordo = null
     where id = p_id and clinica_id = public.auth_clinica_id();
  elsif p_acao = 'encerrar' then
    update public.conversas set status = 'encerrada', nao_lidas = 0, motivo_transbordo = null, versao = versao + 1, bot_pendente_em = null
     where id = p_id and clinica_id = public.auth_clinica_id();
  else
    raise exception 'Ação inválida.';
  end if;
  if not found then raise exception 'Conversa não encontrada.'; end if;
end $$;

-- ---------------------------------------------------------------------
-- LGPD: anonimizar também apaga a conversa inteira
-- ---------------------------------------------------------------------
create or replace function public.clientes_apagar_conversa()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.conversas where cliente_id = new.id;
  return null;
end $$;
create trigger clientes_apagar_conversa_trg after update of anonimizado_em on public.clientes
  for each row when (old.anonimizado_em is null and new.anonimizado_em is not null)
  execute function public.clientes_apagar_conversa();

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.config_agente enable row level security;
alter table public.conversas enable row level security;
alter table public.mensagens enable row level security;
revoke all on public.config_agente, public.conversas, public.mensagens from anon;
revoke insert, delete, truncate on public.config_agente from authenticated;
revoke insert, update, delete, truncate on public.conversas, public.mensagens from authenticated;

create policy config_agente_ler on public.config_agente for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy config_agente_atualizar on public.config_agente for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));
create policy conversas_ler on public.conversas for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy mensagens_ler on public.mensagens for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

revoke execute on function
  public.provisionar_config_agente(), public.clientes_apagar_conversa(),
  public.conversa_receber(uuid,text,text[],text,text,text,text,boolean,timestamptz),
  public.conversa_registrar_sistema(uuid,text,text), public.mensagem_marcar(uuid,boolean,text,text),
  public.conversa_bot_agendar(uuid,integer), public.conversa_bot_reservar(uuid,integer),
  public.conversa_bot_liberar(uuid,uuid,integer,text,text), public.conversa_transferir(uuid,text),
  public.agente_agendar(uuid,uuid,uuid,timestamptz), public.agente_consulta_do_cliente(uuid,uuid),
  public.agente_remarcar(uuid,uuid,timestamptz), public.agente_mudar_status(uuid,uuid,text)
  from public, anon, authenticated;
grant execute on function
  public.conversa_receber(uuid,text,text[],text,text,text,text,boolean,timestamptz),
  public.conversa_registrar_sistema(uuid,text,text), public.mensagem_marcar(uuid,boolean,text,text),
  public.conversa_bot_agendar(uuid,integer), public.conversa_bot_reservar(uuid,integer),
  public.conversa_bot_liberar(uuid,uuid,integer,text,text), public.conversa_transferir(uuid,text),
  public.agente_agendar(uuid,uuid,uuid,timestamptz),
  public.agente_remarcar(uuid,uuid,timestamptz), public.agente_mudar_status(uuid,uuid,text)
  to service_role;

revoke execute on function public.conversa_abrir(uuid), public.conversa_responder(uuid,text), public.conversa_acao(uuid,text) from public, anon;
grant execute on function public.conversa_abrir(uuid), public.conversa_responder(uuid,text), public.conversa_acao(uuid,text) to authenticated;

-- ===== 0020_historico_whatsapp.sql =====
-- =====================================================================
-- 0020 · Importação do histórico recente do WhatsApp (ao parear o aparelho)
-- =====================================================================
-- Mensagens antigas entram sem efeitos: não contam como não lidas, não acionam o assistente e
-- não mexem em conversa que já existe. Conversa criada aqui nasce COM A EQUIPE (o assistente não
-- responde contato antigo sem alguém devolver) e o contato novo fica FORA do funil.
-- =====================================================================

create or replace function public.conversa_importar(p_clinica uuid, p_jid text, p_telefones text[], p_nome text, p_mensagens jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_conv public.conversas;
  v_cliente uuid;
  v_ultima timestamptz;
  v_n integer;
begin
  select least(max((m->>'quando')::timestamptz), now()) into v_ultima from jsonb_array_elements(p_mensagens) m;
  if v_ultima is null or coalesce(cardinality(p_telefones), 0) = 0 then return 0; end if;
  -- mesma trava da entrada ao vivo: não cria o mesmo lead duas vezes
  perform pg_advisory_xact_lock(hashtextextended('conversa:' || p_clinica::text, 0));

  select * into v_conv from public.conversas where clinica_id = p_clinica and jid = p_jid;
  if not found then
    select id into v_cliente from public.clientes
     where clinica_id = p_clinica and telefone_e164 = any (p_telefones) and anonimizado_em is null
     order by array_position(p_telefones, telefone_e164) limit 1;
    if v_cliente is null then
      insert into public.clientes (clinica_id, nome, telefone_e164, origem, status)
        values (p_clinica, coalesce(nullif(left(btrim(p_nome), 80), ''), 'Contato do WhatsApp'), p_telefones[1], 'WhatsApp (histórico)', 'lead')
        returning id into v_cliente;
    end if;
    select * into v_conv from public.conversas where clinica_id = p_clinica and cliente_id = v_cliente;
    if v_conv.id is null then
      insert into public.conversas (clinica_id, cliente_id, jid, modo, ultima_mensagem_em)
        values (p_clinica, v_cliente, p_jid, 'humano', v_ultima) returning * into v_conv;
    end if;
  end if;

  insert into public.mensagens (clinica_id, conversa_id, provedor_id, autor, tipo, texto_cifrado, status, created_at)
    select p_clinica, v_conv.id, m->>'id', case when (m->>'celular')::boolean then 'celular' else 'cliente' end, m->>'tipo',
           m->>'texto', case when (m->>'celular')::boolean then 'enviada' else 'recebida' end, least((m->>'quando')::timestamptz, now())
      from jsonb_array_elements(p_mensagens) m
    on conflict do nothing;
  get diagnostics v_n = row_count;
  update public.conversas set ultima_mensagem_em = greatest(ultima_mensagem_em, v_ultima) where id = v_conv.id;
  return v_n;
end $$;

-- Os nomes chegam em um pacote separado, às vezes depois das mensagens.
create or replace function public.conversa_nomear(p_clinica uuid, p_contatos jsonb)
returns void language sql security definer set search_path = public as $$
  update public.clientes c set nome = left(btrim(x.nome), 80)
    from jsonb_to_recordset(p_contatos) as x(telefone text, nome text)
   where c.clinica_id = p_clinica and c.telefone_e164 = x.telefone and c.nome = 'Contato do WhatsApp'
     and c.anonimizado_em is null and btrim(x.nome) <> ''
$$;

revoke execute on function public.conversa_importar(uuid,text,text[],text,jsonb), public.conversa_nomear(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.conversa_importar(uuid,text,text[],text,jsonb), public.conversa_nomear(uuid,jsonb) to service_role;
notify pgrst, 'reload schema';

-- ===== 0021_midia_conversas.sql =====
-- =====================================================================
-- 0021 · Imagens, áudios e PDFs nas conversas
-- =====================================================================
--   * O arquivo vai para o Storage (bucket privado "conversas", criado pelo servidor), CIFRADO pelo app.
--   * midia_ref_cifrada guarda como baixar do WhatsApp: o arquivo pode ser buscado depois.
--   * Apagar a mensagem (ex.: anonimização LGPD) põe o arquivo na fila de exclusão.
-- =====================================================================

alter table public.mensagens
  add column midia_mime text check (midia_mime ~ '^(image/(jpeg|png|webp|gif)|audio/[a-z0-9.+-]+|application/pdf)$'),
  add column midia_tamanho bigint check (midia_tamanho >= 0),
  add column midia_ref_cifrada text,
  add column midia_caminho text;

create table public.midias_apagar (
  caminho     text primary key,
  created_at  timestamptz not null default now()
);
alter table public.midias_apagar enable row level security;
revoke all on public.midias_apagar from anon, authenticated;

create or replace function public.mensagens_apagar_midia()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.midias_apagar (caminho) values (old.midia_caminho) on conflict do nothing;
  return null;
end $$;
create trigger mensagens_apagar_midia_trg after delete on public.mensagens
  for each row when (old.midia_caminho is not null) execute function public.mensagens_apagar_midia();
revoke execute on function public.mensagens_apagar_midia() from public, anon, authenticated;

-- Mesma função da 0020, agora com os dados da mídia. Reimportar completa a mídia de mensagens antigas.
create or replace function public.conversa_importar(p_clinica uuid, p_jid text, p_telefones text[], p_nome text, p_mensagens jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_conv public.conversas;
  v_cliente uuid;
  v_ultima timestamptz;
  v_n integer;
begin
  select least(max((m->>'quando')::timestamptz), now()) into v_ultima from jsonb_array_elements(p_mensagens) m;
  if v_ultima is null or coalesce(cardinality(p_telefones), 0) = 0 then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended('conversa:' || p_clinica::text, 0));

  select * into v_conv from public.conversas where clinica_id = p_clinica and jid = p_jid;
  if not found then
    select id into v_cliente from public.clientes
     where clinica_id = p_clinica and telefone_e164 = any (p_telefones) and anonimizado_em is null
     order by array_position(p_telefones, telefone_e164) limit 1;
    if v_cliente is null then
      insert into public.clientes (clinica_id, nome, telefone_e164, origem, status)
        values (p_clinica, coalesce(nullif(left(btrim(p_nome), 80), ''), 'Contato do WhatsApp'), p_telefones[1], 'WhatsApp (histórico)', 'lead')
        returning id into v_cliente;
    end if;
    select * into v_conv from public.conversas where clinica_id = p_clinica and cliente_id = v_cliente;
    if v_conv.id is null then
      insert into public.conversas (clinica_id, cliente_id, jid, modo, ultima_mensagem_em)
        values (p_clinica, v_cliente, p_jid, 'humano', v_ultima) returning * into v_conv;
    end if;
  end if;

  insert into public.mensagens (clinica_id, conversa_id, provedor_id, autor, tipo, texto_cifrado, status, created_at, midia_mime, midia_tamanho, midia_ref_cifrada)
    select distinct on (m->>'id') p_clinica, v_conv.id, m->>'id', case when (m->>'celular')::boolean then 'celular' else 'cliente' end, m->>'tipo',
           m->>'texto', case when (m->>'celular')::boolean then 'enviada' else 'recebida' end, least((m->>'quando')::timestamptz, now()),
           m->>'midia_mime', (m->>'midia_tamanho')::bigint, m->>'midia_ref'
      from jsonb_array_elements(p_mensagens) m
    on conflict (conversa_id, provedor_id) where provedor_id is not null do update
      set midia_mime = excluded.midia_mime, midia_tamanho = excluded.midia_tamanho, midia_ref_cifrada = excluded.midia_ref_cifrada
      where mensagens.midia_ref_cifrada is null and excluded.midia_ref_cifrada is not null;
  get diagnostics v_n = row_count;
  update public.conversas set ultima_mensagem_em = greatest(ultima_mensagem_em, v_ultima) where id = v_conv.id;
  return v_n;
end $$;
notify pgrst, 'reload schema';

-- ===== 0022_provedor_ia.sql =====
-- =====================================================================
-- 0022 · Escolha da IA do assistente (Claude ou Gemini), modelo e chave
-- =====================================================================
-- A chave fica em tabela à parte, cifrada pelo app e invisível para o navegador
-- (RLS sem políticas, sem grants). Para a tela só vão os 4 últimos caracteres.
-- =====================================================================

alter table public.config_agente
  add column provedor text not null default 'claude' check (provedor in ('claude','gemini')),
  add column modelo text not null default 'claude-opus-5-6' check (modelo ~ '^[A-Za-z0-9._-]{1,100}$');

create table public.agente_chaves (
  clinica_id     uuid not null references public.clinicas(id) on delete cascade,
  provedor       text not null check (provedor in ('claude','gemini')),
  chave_cifrada  text not null,
  final          text not null check (length(final) <= 4),
  updated_at     timestamptz not null default now(),
  primary key (clinica_id, provedor)
);
create trigger agente_chaves_updated_at before update on public.agente_chaves
  for each row execute function public.set_updated_at();
alter table public.agente_chaves enable row level security;
revoke all on public.agente_chaves from anon, authenticated;
notify pgrst, 'reload schema';

-- ===== 0023_alertas.sql =====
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

-- ===== 0024_acoes_mensagens.sql =====
-- =====================================================================
-- 0024 · Ações do WhatsApp Web nas conversas
-- =====================================================================
--   * responder citando, reagir, encaminhar, editar, apagar, favoritar, fixar, entregue/lido.
--   * A linha da mensagem nunca é excluída (reentrega ou reimportação a traria de volta):
--     "apagada" perde texto e arquivo; "oculta" some só da tela do sistema.
-- =====================================================================

alter table public.mensagens
  add column provedor_extras text[],                    -- outros ids da mesma mensagem (resposta em partes, nome antes do áudio)
  add column resposta_a      uuid references public.mensagens(id) on delete set null,
  add column encaminhada     boolean not null default false,
  add column editada_em      timestamptz,
  add column apagada_em      timestamptz,
  add column oculta_em       timestamptz,
  add column favorita        boolean not null default false,
  add column reacao_cliente  text check (length(reacao_cliente) <= 32),
  add column reacao_equipe   text check (length(reacao_equipe) <= 32),
  add column entrega         smallint not null default 0 check (entrega between 0 and 2);  -- 1 = entregue, 2 = lida
create index mensagens_clinica_provedor_idx on public.mensagens (clinica_id, provedor_id);
create index mensagens_extras_idx on public.mensagens using gin (provedor_extras);
create index mensagens_resposta_idx on public.mensagens (resposta_a) where resposta_a is not null;

alter table public.conversas add column fixada_em timestamptz;

-- Mensagem apagada não guarda nem volta a receber arquivo (download em andamento, reimportação)
create or replace function public.mensagens_limpar_apagada()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.midias_apagar (caminho)
    select distinct x from unnest(array[old.midia_caminho, new.midia_caminho]) x where x is not null on conflict do nothing;
  new.midia_mime := null; new.midia_tamanho := null; new.midia_ref_cifrada := null; new.midia_caminho := null;
  new.reacao_cliente := null; new.reacao_equipe := null; new.favorita := false;
  return new;
end $$;
create trigger mensagens_limpar_apagada_trg before update on public.mensagens
  for each row when (new.apagada_em is not null) execute function public.mensagens_limpar_apagada();

-- Dados complementares de uma mensagem já registrada
create or replace function public.mensagem_anotar(p_id uuid, p_extras text[] default null, p_resposta uuid default null, p_encaminhada boolean default false)
returns void language sql security definer set search_path = public as $$
  update public.mensagens m set provedor_extras = coalesce(p_extras, m.provedor_extras),
         resposta_a = coalesce((select r.id from public.mensagens r where r.id = p_resposta and r.conversa_id = m.conversa_id), m.resposta_a),
         encaminhada = m.encaminhada or p_encaminhada
   where m.id = p_id
$$;

create or replace function public.mensagem_contexto(p_conversa uuid, p_provedor_id text, p_citada text, p_encaminhada boolean)
returns void language sql security definer set search_path = public as $$
  update public.mensagens m set encaminhada = p_encaminhada,
         resposta_a = (select r.id from public.mensagens r where r.conversa_id = p_conversa and (r.provedor_id = p_citada or r.provedor_extras @> array[p_citada]) limit 1)
   where m.conversa_id = p_conversa and m.provedor_id = p_provedor_id
$$;

-- O que acontece no WhatsApp com uma mensagem já registrada. p_celular: feito pela clínica (no aparelho).
-- Cada lado só edita e apaga o que é seu, e só dentro da própria conversa.
create or replace function public.mensagem_evento(p_clinica uuid, p_jids text[], p_provedor_id text, p_celular boolean, p_tipo text, p_valor text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  m public.mensagens;
begin
  select x.* into m from public.mensagens x join public.conversas c on c.id = x.conversa_id
   where x.clinica_id = p_clinica and (x.provedor_id = p_provedor_id or x.provedor_extras @> array[p_provedor_id])
     and (p_tipo = 'entrega' or c.jid is null or c.jid = any (p_jids))
   limit 1;
  if not found or m.apagada_em is not null then return false; end if;

  if p_tipo = 'entrega' then
    if m.autor = 'cliente' then return false; end if;
    update public.mensagens set entrega = greatest(entrega, p_valor::smallint) where id = m.id;
  elsif p_tipo = 'reacao' then
    if p_celular then update public.mensagens set reacao_equipe = nullif(p_valor, '') where id = m.id;
    else update public.mensagens set reacao_cliente = nullif(p_valor, '') where id = m.id; end if;
  elsif p_tipo in ('edicao','apagada') then
    -- em resposta enviada em partes, o evento vale só para uma delas: mantém o registro
    if (m.autor = 'cliente') = p_celular or coalesce(cardinality(m.provedor_extras), 0) > 0 then return false; end if;
    if p_tipo = 'edicao' then
      update public.mensagens set texto_cifrado = p_valor, editada_em = now() where id = m.id;
    else
      update public.mensagens set texto_cifrado = p_valor, apagada_em = now() where id = m.id;
    end if;
    if m.autor = 'cliente' then
      -- resposta do assistente em preparo é refeita; se a pergunta foi apagada, não há o que responder
      update public.conversas c set versao = c.versao + 1,
             bot_pendente_em = case when p_tipo = 'apagada' and not exists (
               select 1 from public.mensagens o where o.conversa_id = c.id and o.autor = 'cliente' and o.apagada_em is null and o.created_at >= m.created_at) then null else c.bot_pendente_em end
       where c.id = m.conversa_id;
    end if;
  else
    raise exception 'Evento desconhecido.';
  end if;
  return true;
end $$;

revoke execute on function public.mensagens_limpar_apagada(), public.mensagem_anotar(uuid,text[],uuid,boolean),
  public.mensagem_contexto(uuid,text,text,boolean), public.mensagem_evento(uuid,text[],text,boolean,text,text) from public, anon, authenticated;
grant execute on function public.mensagem_anotar(uuid,text[],uuid,boolean),
  public.mensagem_contexto(uuid,text,text,boolean), public.mensagem_evento(uuid,text[],text,boolean,text,text) to service_role;
notify pgrst, 'reload schema';

-- ===== 0025_resposta_equipe.sql =====
-- =====================================================================
-- 0025 · A equipe responde o aviso pelo WhatsApp e o assistente conclui
-- =====================================================================
-- Só vale para números cadastrados em alerta_numeros. A resposta fica cifrada na conversa
-- até o assistente repassar ao cliente, e é descartada se alguém assumir a conversa.
-- =====================================================================

alter table public.alertas
  add column provedor_id text,             -- id do aviso no WhatsApp: identifica qual foi respondido
  add column resposta_provedor_id text;    -- última resposta tratada (o WhatsApp pode entregar duas vezes)
create index alertas_provedor_idx on public.alertas (clinica_id, provedor_id) where provedor_id is not null;

alter table public.conversas
  add column equipe_resposta_cifrada text,
  add column equipe_numero_id uuid references public.alerta_numeros(id) on delete set null;

create or replace function public.conversas_descartar_resposta()
returns trigger language plpgsql set search_path = public as $$
begin
  new.equipe_resposta_cifrada := null;
  new.equipe_numero_id := null;
  return new;
end $$;
create trigger conversas_descartar_resposta_trg before update on public.conversas
  for each row when (new.equipe_resposta_cifrada is not null and (new.modo = 'humano' or new.status = 'encerrada'))
  execute function public.conversas_descartar_resposta();

-- nao_equipe / nao_aviso = mensagem comum, segue o caminho normal
create or replace function public.alerta_responder(p_clinica uuid, p_telefones text[], p_citada text, p_provedor_id text, p_texto_cifrado text)
returns table (resultado text, conversa_id uuid)
language plpgsql security definer set search_path = public as $$
declare
  n public.alerta_numeros;
  a public.alertas;
  v_conv uuid;
  v_qtd integer;
begin
  select x.* into n from public.alerta_numeros x where x.clinica_id = p_clinica and x.telefone_e164 = any (p_telefones) limit 1;
  if not found then return query select 'nao_equipe'::text, null::uuid; return; end if;
  if exists (select 1 from public.alertas x where x.numero_id = n.id and x.resposta_provedor_id = p_provedor_id) then
    return query select 'repetida'::text, null::uuid; return;
  end if;

  if p_citada is not null then
    select x.* into a from public.alertas x where x.numero_id = n.id and x.provedor_id = p_citada;
    if not found then return query select 'nao_aviso'::text, null::uuid; return; end if;
  else
    -- sem citar: só quando não há dúvida sobre qual cliente é
    select count(distinct x.conversa_id) into v_qtd from public.alertas x join public.conversas c on c.id = x.conversa_id
     where x.numero_id = n.id and x.tipo = 'atendimento' and x.status = 'enviado' and x.created_at > now() - interval '24 hours'
       and c.modo = 'humano' and c.status = 'aberta' and c.motivo_transbordo is not null;
    if v_qtd = 0 then return query select 'nao_aviso'::text, null::uuid; return; end if;
    if v_qtd > 1 then return query select 'varios'::text, null::uuid; return; end if;
    select x.* into a from public.alertas x join public.conversas c on c.id = x.conversa_id
     where x.numero_id = n.id and x.tipo = 'atendimento' and x.status = 'enviado' and x.created_at > now() - interval '24 hours'
       and c.modo = 'humano' and c.status = 'aberta' and c.motivo_transbordo is not null
     order by x.created_at desc limit 1;
  end if;
  if p_texto_cifrado is null then return query select 'sem_texto'::text, null::uuid; return; end if;

  v_conv := coalesce(a.conversa_id, (select c.id from public.conversas c join public.agendamentos g on g.cliente_id = c.cliente_id where g.id = a.agendamento_id));
  if v_conv is null then return query select 'sem_conversa'::text, null::uuid; return; end if;
  if not exists (select 1 from public.config_agente k where k.clinica_id = p_clinica and k.ativo) then
    return query select 'assistente_desligado'::text, null::uuid; return;
  end if;

  update public.alertas x set resposta_provedor_id = p_provedor_id where x.id = a.id;
  update public.conversas c set modo = 'bot', status = 'aberta', responsavel_id = null, motivo_transbordo = null, versao = c.versao + 1,
         equipe_resposta_cifrada = p_texto_cifrado, equipe_numero_id = n.id,
         bot_pendente_em = now(), bot_tentativas = 0, bot_reserva = null, bot_reservado_em = null
   where c.id = v_conv;
  return query select 'ok'::text, v_conv;
end $$;

-- Horário decidido pela equipe: nasce confirmado, com ou sem sinal. Conflitos e expediente continuam valendo.
create or replace function public.equipe_agendar(p_conversa uuid, p_servico uuid, p_profissional uuid, p_inicio timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.conversas;
  v_id uuid;
begin
  select * into c from public.conversas where id = p_conversa and modo = 'bot' and equipe_resposta_cifrada is not null for share;
  if not found then raise exception 'A equipe assumiu esta conversa.'; end if;
  if p_inicio < now() then raise exception 'Este horário já passou.'; end if;
  -- a resposta pode ser refeita (o cliente escreveu no meio): não marca duas vezes
  select id into v_id from public.agendamentos where cliente_id = c.cliente_id and servico_id = p_servico and profissional_id = p_profissional
     and inicio = p_inicio and status in ('pre_agendado','confirmado');
  if v_id is not null then
    perform public.equipe_confirmar(p_conversa, v_id);
    return v_id;
  end if;
  return public.agenda_criar(c.clinica_id, c.cliente_id, p_servico, p_profissional, p_inicio, null, 'agente', false, null, 'confirmado');
end $$;

create or replace function public.equipe_confirmar(p_conversa uuid, p_agendamento uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  a public.agendamentos := public.agente_consulta_do_cliente(p_conversa, p_agendamento);
begin
  if not exists (select 1 from public.conversas where id = p_conversa and equipe_resposta_cifrada is not null) then raise exception 'A equipe assumiu esta conversa.'; end if;
  if a.status = 'pre_agendado' then perform public.agenda_status(a.clinica_id, a.id, 'confirmado', null); end if;
end $$;

revoke execute on function public.conversas_descartar_resposta(), public.alerta_responder(uuid,text[],text,text,text),
  public.equipe_agendar(uuid,uuid,uuid,timestamptz), public.equipe_confirmar(uuid,uuid) from public, anon, authenticated;
grant execute on function public.alerta_responder(uuid,text[],text,text,text),
  public.equipe_agendar(uuid,uuid,uuid,timestamptz), public.equipe_confirmar(uuid,uuid) to service_role;
notify pgrst, 'reload schema';

-- =====================================================================
-- 0026 · A conversa fica sempre com o assistente
-- =====================================================================
-- O app devolve a conversa ao assistente quando o cliente escreve. Aqui: o pedido que espera a
-- equipe não se perde quando o assistente continua respondendo, e um pedido novo gera novo aviso.
-- O pedido só é encerrado quando a resposta da equipe chega ao cliente: antes disso ela pode tirar dúvidas.
-- =====================================================================

create or replace function public.conversa_bot_liberar(p_conversa uuid, p_reserva uuid, p_versao integer, p_texto_cifrado text, p_motivo text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.conversas;
  v_msg uuid;
begin
  select * into c from public.conversas where id = p_conversa for update;
  if not found or c.bot_reserva is distinct from p_reserva then return null; end if;
  if c.modo <> 'bot' or c.status <> 'aberta' or c.versao <> p_versao then
    update public.conversas set bot_reserva = null, bot_reservado_em = null where id = c.id;
    return null;
  end if;
  insert into public.mensagens (clinica_id, conversa_id, autor, texto_cifrado, status)
    values (c.clinica_id, c.id, 'bot', p_texto_cifrado, 'enviando') returning id into v_msg;
  update public.conversas
     set bot_reserva = null, bot_reservado_em = null, bot_pendente_em = null, bot_tentativas = 0, ultima_mensagem_em = now(),
         modo = case when p_motivo is null then 'bot' else 'humano' end,
         motivo_transbordo = coalesce(left(p_motivo, 300), motivo_transbordo),  -- o pedido segue esperando a equipe
         nao_lidas = case when coalesce(p_motivo, motivo_transbordo) is null then 0 else greatest(nao_lidas, 1) end
   where id = c.id;
  perform public.funil_mover(c.clinica_id, c.cliente_id, 'em_conversa', array['novo']);
  return v_msg;
end $$;

create or replace function public.alerta_responder(p_clinica uuid, p_telefones text[], p_citada text, p_provedor_id text, p_texto_cifrado text)
returns table (resultado text, conversa_id uuid)
language plpgsql security definer set search_path = public as $$
declare
  n public.alerta_numeros;
  a public.alertas;
  v_conv uuid;
  v_qtd integer;
begin
  select x.* into n from public.alerta_numeros x where x.clinica_id = p_clinica and x.telefone_e164 = any (p_telefones) limit 1;
  if not found then return query select 'nao_equipe'::text, null::uuid; return; end if;
  if exists (select 1 from public.alertas x where x.numero_id = n.id and x.resposta_provedor_id = p_provedor_id) then
    return query select 'repetida'::text, null::uuid; return;
  end if;

  if p_citada is not null then
    select x.* into a from public.alertas x where x.numero_id = n.id and x.provedor_id = p_citada;
  end if;
  if a.id is null then
    -- sem citar um aviso: só quando não há dúvida sobre qual cliente é
    select count(distinct x.conversa_id) into v_qtd from public.alertas x join public.conversas c on c.id = x.conversa_id
     where x.numero_id = n.id and x.tipo = 'atendimento' and x.status = 'enviado' and x.created_at > now() - interval '24 hours'
       and c.status = 'aberta' and c.motivo_transbordo is not null;
    if v_qtd = 0 then return query select 'nao_aviso'::text, null::uuid; return; end if;
    if v_qtd > 1 then return query select 'varios'::text, null::uuid; return; end if;
    select x.* into a from public.alertas x join public.conversas c on c.id = x.conversa_id
     where x.numero_id = n.id and x.tipo = 'atendimento' and x.status = 'enviado' and x.created_at > now() - interval '24 hours'
       and c.status = 'aberta' and c.motivo_transbordo is not null
     order by x.created_at desc limit 1;
  end if;
  if p_texto_cifrado is null then return query select 'sem_texto'::text, null::uuid; return; end if;

  v_conv := coalesce(a.conversa_id, (select c.id from public.conversas c join public.agendamentos g on g.cliente_id = c.cliente_id where g.id = a.agendamento_id));
  if v_conv is null then return query select 'sem_conversa'::text, null::uuid; return; end if;
  if not exists (select 1 from public.config_agente k where k.clinica_id = p_clinica and k.ativo) then
    return query select 'assistente_desligado'::text, null::uuid; return;
  end if;

  update public.alertas x set resposta_provedor_id = p_provedor_id where x.id = a.id;
  update public.conversas c set modo = 'bot', status = 'aberta', responsavel_id = null, versao = c.versao + 1,
         equipe_resposta_cifrada = p_texto_cifrado, equipe_numero_id = n.id,
         bot_pendente_em = now(), bot_tentativas = 0, bot_reserva = null, bot_reservado_em = null
   where c.id = v_conv;
  return query select 'ok'::text, v_conv;
end $$;

drop trigger if exists conversas_alertas_trg on public.conversas;
create trigger conversas_alertas_trg after update of motivo_transbordo on public.conversas
  for each row when (new.motivo_transbordo is not null and new.motivo_transbordo is distinct from old.motivo_transbordo)
  execute function public.alertas_de_conversa();
notify pgrst, 'reload schema';


-- =====================================================================
-- 0027 · O cliente aceita o horário antes de marcar
-- =====================================================================
-- A equipe responde com o horário, o assistente o apresenta ao cliente e só marca quando ele aceita.
-- O horário aprovado fica aqui: o cliente só consegue aceitar o que a equipe liberou.
-- =====================================================================

-- lista de {servico_id, profissional_id, inicio, agendamento_id (só na remarcação)}
alter table public.conversas add column if not exists horarios_aprovados jsonb;

-- marca (ou remarca) uma opção; uso interno das duas funções abaixo
create or replace function public.horario_aplicar(p_conversa uuid, p_opcao jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.conversas;
  a public.agendamentos;
  v_inicio timestamptz := (p_opcao->>'inicio')::timestamptz;
  v_id uuid := (p_opcao->>'agendamento_id')::uuid;
begin
  select * into c from public.conversas where id = p_conversa;
  if v_inicio is null or v_inicio < now() then raise exception 'Este horário já passou.'; end if;
  if v_id is not null then
    a := public.agente_consulta_do_cliente(p_conversa, v_id);
    if a.inicio <> v_inicio then perform public.agenda_remarcar(a.clinica_id, a.id, v_inicio); end if;
  else
    -- a resposta pode ser refeita, ou alguém já marcou pelo painel: não marca duas vezes
    select * into a from public.agendamentos where cliente_id = c.cliente_id and servico_id = (p_opcao->>'servico_id')::uuid
       and profissional_id = (p_opcao->>'profissional_id')::uuid and inicio = v_inicio and status in ('pre_agendado','confirmado');
    if not found then
      return public.agenda_criar(c.clinica_id, c.cliente_id, (p_opcao->>'servico_id')::uuid, (p_opcao->>'profissional_id')::uuid, v_inicio, null, 'agente', false, null, 'confirmado');
    end if;
  end if;
  if a.status = 'pre_agendado' then perform public.agenda_status(a.clinica_id, a.id, 'confirmado', null); end if;
  return a.id;
end $$;

-- guarda os horários da resposta da equipe, depois de testar se cada um pode mesmo ser marcado
create or replace function public.horarios_aprovar(p_conversa uuid, p_opcoes jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  o jsonb;
begin
  perform 1 from public.conversas where id = p_conversa and modo = 'bot' and equipe_resposta_cifrada is not null for update;
  if not found then raise exception 'A equipe assumiu esta conversa.'; end if;
  for o in select * from jsonb_array_elements(p_opcoes) loop
    begin
      perform public.horario_aplicar(p_conversa, o);
      raise exception using errcode = 'AU001', message = 'teste';  -- desfaz: era só para conferir as regras da agenda
    exception when sqlstate 'AU001' then null;
    end;
  end loop;
  update public.conversas set horarios_aprovados = p_opcoes where id = p_conversa;
end $$;

-- o cliente aceitou a opção (1, 2...): marca e encerra a proposta
create or replace function public.horario_aceitar(p_conversa uuid, p_opcao integer)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.conversas;
  v_id uuid;
begin
  select * into c from public.conversas where id = p_conversa and modo = 'bot' and status = 'aberta' for update;
  if not found then raise exception 'A equipe assumiu esta conversa.'; end if;
  if p_opcao < 1 or c.horarios_aprovados->(p_opcao - 1) is null then raise exception 'Não há horário aprovado pela equipe para aceitar.'; end if;
  v_id := public.horario_aplicar(p_conversa, c.horarios_aprovados->(p_opcao - 1));
  update public.conversas set horarios_aprovados = null where id = p_conversa;
  return v_id;
end $$;

revoke execute on function public.horario_aplicar(uuid,jsonb), public.horarios_aprovar(uuid,jsonb), public.horario_aceitar(uuid,integer) from public, anon, authenticated;
grant execute on function public.horarios_aprovar(uuid,jsonb), public.horario_aceitar(uuid,integer) to service_role;
notify pgrst, 'reload schema';

-- =====================================================================
-- 0028 · Credenciais do Google Agenda pela tela
-- =====================================================================
-- ID e chave secreta do aplicativo criado pela clínica no Google. A chave fica cifrada pelo app e
-- invisível para o navegador (RLS sem políticas, sem grants): só service_role.
-- =====================================================================

create table if not exists public.google_app (
  clinica_id             uuid primary key references public.clinicas(id) on delete cascade,
  client_id              text not null check (length(client_id) between 10 and 200),
  client_secret_cifrado  text not null,
  updated_at             timestamptz not null default now()
);
drop trigger if exists google_app_updated_at on public.google_app;
create trigger google_app_updated_at before update on public.google_app
  for each row execute function public.set_updated_at();
alter table public.google_app enable row level security;
revoke all on public.google_app from anon, authenticated;
grant select, insert, update, delete on public.google_app to service_role;
notify pgrst, 'reload schema';

-- =====================================================================
-- 0029 · Resumo para o widget do iPhone
-- =====================================================================
-- O widget lê direto do Supabase, com um código de acesso da clínica (256 bits), porque o sistema pode
-- estar só na rede local. O código só serve para esta função: um resumo curto, somente leitura, sem
-- telefone, sobrenome ou conversa. Trocar ou apagar o código corta o acesso na hora.
-- =====================================================================

create table if not exists public.widget_acessos (
  clinica_id     uuid primary key references public.clinicas(id) on delete cascade,
  token_hash     text not null unique,
  token_cifrado  text not null,        -- para montar de novo o código do widget na tela do administrador
  usado_em       timestamptz,
  created_at     timestamptz not null default now()
);
alter table public.widget_acessos enable row level security;
revoke all on public.widget_acessos from anon, authenticated;
grant select, insert, update, delete on public.widget_acessos to service_role;

create or replace function public.widget_resumo(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid;
  v_nome text;
  v_fuso text;
  v_pedidos jsonb;
  v_cancelados jsonb;
begin
  update public.widget_acessos set usado_em = now()
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') returning clinica_id into v_clinica;
  if v_clinica is null then return null; end if;
  select nome, fuso_horario into v_nome, v_fuso from public.clinicas where id = v_clinica;

  -- depende da equipe: pedido que o assistente passou adiante, ou "remarcar" em resposta a um lembrete
  with itens as (
    select cl.nome, coalesce(btrim(substring(c.motivo_transbordo from 'Tratamento: ([^\n]+)')), 'Precisa de resposta') as texto,
           coalesce((select max(a.created_at) from public.alertas a where a.conversa_id = c.id and a.tipo = 'atendimento'), c.ultima_mensagem_em) as desde
      from public.conversas c join public.clientes cl on cl.id = c.cliente_id
     where c.clinica_id = v_clinica and c.status = 'aberta' and c.motivo_transbordo is not null
    union all
    select cl.nome, 'Remarcar ' || s.nome, l.resposta_em
      from public.lembretes l join public.clientes cl on cl.id = l.cliente_id
      join public.agendamentos g on g.id = l.agendamento_id join public.servicos s on s.id = g.servico_id
     where l.clinica_id = v_clinica and l.resposta = 'remarcar' and l.resolvido_em is null and g.inicio > now() and g.status in ('pre_agendado','confirmado')
  ), ordem as (select *, row_number() over (order by desde) as n from itens)
  select jsonb_build_object('total', count(*), 'itens', coalesce(jsonb_agg(jsonb_build_object(
           'nome', left(split_part(btrim(nome), ' ', 1), 20), 'texto', left(texto, 40), 'desde', desde) order by n) filter (where n <= 6), '[]'))
    into v_pedidos from ordem;

  with ordem as (
    select cl.nome, s.nome as servico, g.inicio, g.motivo_cancelamento as motivo, row_number() over (order by g.cancelado_em desc) as n
      from public.agendamentos g join public.clientes cl on cl.id = g.cliente_id join public.servicos s on s.id = g.servico_id
     where g.clinica_id = v_clinica and g.status = 'cancelado' and g.cancelado_em > now() - interval '3 days'
  )
  select jsonb_build_object('total', count(*), 'itens', coalesce(jsonb_agg(jsonb_build_object(
           'nome', left(split_part(btrim(nome), ' ', 1), 20), 'texto', left(servico, 40),
           'quando', to_char(inicio at time zone v_fuso, 'DD/MM HH24:MI'),
           'por', case motivo when 'cancelado_pelo_cliente' then 'pelo cliente' when 'sinal_expirado' then 'prazo do sinal' end) order by n) filter (where n <= 6), '[]'))
    into v_cancelados from ordem;

  return jsonb_build_object('clinica', v_nome, 'pedidos', v_pedidos, 'cancelados', v_cancelados);
end $$;
revoke execute on function public.widget_resumo(text) from public, authenticated;
grant execute on function public.widget_resumo(text) to anon;
notify pgrst, 'reload schema';

-- >>> 0030_marketing.sql
-- =====================================================================
-- 0030 · Equipe de marketing (agentes de IA) e publicação no Instagram
-- =====================================================================
--   * Os agentes só preparam: publicar exige aprovação de um administrador (CHECK na tabela).
--   * Mudar texto ou mídia depois de aprovado cancela a aprovação (trigger).
--   * O texto publicado é o que foi aprovado (texto_final), com a identificação do profissional.
--   * Publicação NO MÁXIMO UMA VEZ: publish_enviado_em é gravado antes do pedido e nunca há reenvio às cegas.
--   * Gasto com imagem e vídeo tem teto mensal, conferido com trava antes de cada geração.
--   * Nenhum dado de cliente entra aqui.
-- =====================================================================

create table if not exists public.marketing_config (
  clinica_id           uuid primary key references public.clinicas(id) on delete cascade,
  automatico           boolean not null default false,      -- monta a semana sozinha (a aprovação continua humana)
  publico              text not null default '' check (length(publico) <= 1000),
  tom                  text not null default '' check (length(tom) <= 500),
  objetivos            text not null default '' check (length(objetivos) <= 1000),
  evitar               text not null default '' check (length(evitar) <= 1000),
  assinatura           text not null check (length(btrim(assinatura)) between 5 and 200),
  posts_semana         integer not null default 3 check (posts_semana between 1 and 7),
  gerar_midia          boolean not null default true,
  limite_mensal_usd    numeric(8,2) not null default 10 check (limite_mensal_usd between 0 and 1000),
  updated_at           timestamptz not null default now()
);
drop trigger if exists marketing_config_updated_at on public.marketing_config;
create trigger marketing_config_updated_at before update on public.marketing_config
  for each row execute function public.set_updated_at();

-- Acesso ao Instagram: cifrado pelo app e invisível para o navegador (RLS sem políticas)
create table if not exists public.marketing_instagram (
  clinica_id     uuid primary key references public.clinicas(id) on delete cascade,
  ig_user_id     text not null check (ig_user_id ~ '^[0-9]{1,30}$'),
  usuario        text not null,
  token_cifrado  text not null,
  expira_em      timestamptz not null,
  renovado_em    timestamptz not null default now(),
  erro           text
);

create table if not exists public.marketing_posts (
  id                  uuid primary key default gen_random_uuid(),
  clinica_id          uuid not null references public.clinicas(id) on delete cascade,
  status              text not null default 'redacao'
                      check (status in ('redacao','midia','revisao','aprovacao','agendado','publicando','publicado','falhou','descartado')),
  formato             text not null check (formato in ('imagem','reel')),
  tema                text not null check (length(btrim(tema)) between 3 and 300),
  objetivo            text not null default '' check (length(objetivo) <= 200),
  angulo              text not null default '' check (length(angulo) <= 600),
  instrucao           text check (length(instrucao) <= 1500),   -- pedido de ajuste (da pessoa ou do revisor)
  legenda             text not null default '' check (length(legenda) <= 2200),
  hashtags            text[] not null default '{}' check (cardinality(hashtags) <= 30),
  texto_alt           text not null default '' check (length(texto_alt) <= 1000),
  midia_propria       boolean not null default false,
  midia_caminho       text,
  midia_mime          text check (midia_mime in ('image/jpeg','video/mp4','video/quicktime')),
  midia_ia            boolean not null default false,
  parecer             jsonb,
  refacoes            integer not null default 0,
  versao              integer not null default 1,
  publicar_em         timestamptz,
  aprovado_por        uuid references public.usuarios(id) on delete set null,
  aprovado_em         timestamptz,
  texto_final         text check (length(texto_final) <= 2200),
  container_id        text,
  publicando_desde    timestamptz,
  publish_enviado_em  timestamptz,
  ig_media_id         text,
  permalink           text,
  publicado_em        timestamptz,
  metricas            jsonb,
  metricas_em         timestamptz,
  erro                text,
  tentativas          integer not null default 0,
  reserva             uuid,
  reservado_ate       timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint marketing_so_publica_aprovado check (
    status not in ('agendado','publicando','publicado')
    or (aprovado_em is not null and texto_final is not null and midia_caminho is not null and publicar_em is not null))
);
create index if not exists marketing_posts_clinica_idx on public.marketing_posts (clinica_id, created_at desc);
create index if not exists marketing_posts_fila_idx on public.marketing_posts (status, reservado_ate);
drop trigger if exists marketing_posts_updated_at on public.marketing_posts;
create trigger marketing_posts_updated_at before update on public.marketing_posts
  for each row execute function public.set_updated_at();

create or replace function public.marketing_posts_conteudo()
returns trigger language plpgsql set search_path = public as $$
begin
  if (new.legenda, new.hashtags, new.texto_alt, new.midia_caminho, new.formato)
     is distinct from (old.legenda, old.hashtags, old.texto_alt, old.midia_caminho, old.formato) then
    if old.status in ('publicando','publicado') then
      raise exception 'Este post já foi para o Instagram e não pode mais ser alterado.';
    end if;
    new.versao := old.versao + 1;
    new.aprovado_por := null; new.aprovado_em := null; new.texto_final := null;
    if new.status = 'agendado' then new.status := 'aprovacao'; end if;
  end if;
  return new;
end $$;
drop trigger if exists marketing_posts_conteudo_trg on public.marketing_posts;
create trigger marketing_posts_conteudo_trg before update on public.marketing_posts
  for each row execute function public.marketing_posts_conteudo();

-- Trabalhos sem post: montar a semana e analisar resultados
create table if not exists public.marketing_pedidos (
  id             uuid primary key default gen_random_uuid(),
  clinica_id     uuid not null references public.clinicas(id) on delete cascade,
  tipo           text not null check (tipo in ('plano','analise')),
  tema           text not null default '' check (length(tema) <= 500),
  quantidade     integer not null default 3 check (quantidade between 1 and 7),
  status         text not null default 'pendente' check (status in ('pendente','feito','falhou')),
  resultado      jsonb,
  erro           text,
  tentativas     integer not null default 0,
  reserva        uuid,
  reservado_ate  timestamptz,
  created_at     timestamptz not null default now()
);
-- clique duplo não gera trabalho (nem gasto) em dobro
create unique index if not exists marketing_pedidos_um_por_vez on public.marketing_pedidos (clinica_id, tipo) where status = 'pendente';

create table if not exists public.marketing_atividades (
  id          bigint generated always as identity primary key,
  clinica_id  uuid not null references public.clinicas(id) on delete cascade,
  post_id     uuid references public.marketing_posts(id) on delete set null,
  agente      text not null check (agente in ('estrategista','redator','diretor','revisor','publicador','analista')),
  texto       text not null check (length(texto) <= 500),
  ok          boolean not null default true,
  custo_usd   numeric(8,4) not null default 0 check (custo_usd >= 0),
  created_at  timestamptz not null default now()
);
create index if not exists marketing_atividades_idx on public.marketing_atividades (clinica_id, created_at desc);

-- ---------------------------------------------------------------------
-- Painel (administrador)
-- ---------------------------------------------------------------------
create or replace function public.marketing_exigir_admin()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.auth_clinica_id();
begin
  if v is null or not public.tem_papel('admin') then raise exception 'Você não tem permissão para esta ação.' using errcode = '42501'; end if;
  return v;
end $$;

create or replace function public.marketing_pedir(p_tipo text, p_tema text default '', p_quantidade integer default 3)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin(); v_id uuid;
begin
  if not exists (select 1 from public.marketing_config where clinica_id = v_clinica) then
    raise exception 'Preencha primeiro as informações da equipe em Configurar.';
  end if;
  insert into public.marketing_pedidos (clinica_id, tipo, tema, quantidade)
    values (v_clinica, p_tipo, coalesce(btrim(p_tema), ''), coalesce(p_quantidade, 3))
    on conflict (clinica_id, tipo) where status = 'pendente' do nothing returning id into v_id;
  if v_id is null then raise exception 'A equipe já está fazendo isso. Aguarde terminar.'; end if;
  return v_id;
end $$;

create or replace function public.marketing_criar_post(p_tema text, p_formato text, p_instrucao text, p_midia_propria boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin(); v_id uuid;
begin
  if not exists (select 1 from public.marketing_config where clinica_id = v_clinica) then
    raise exception 'Preencha primeiro as informações da equipe em Configurar.';
  end if;
  insert into public.marketing_posts (clinica_id, tema, formato, instrucao, midia_propria)
    values (v_clinica, btrim(p_tema), p_formato, nullif(btrim(p_instrucao), ''), coalesce(p_midia_propria, false)) returning id into v_id;
  return v_id;
end $$;

create or replace function public.marketing_editar(p_id uuid, p_legenda text, p_hashtags text[], p_texto_alt text)
returns void language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin();
begin
  update public.marketing_posts
     set legenda = btrim(p_legenda), hashtags = p_hashtags, texto_alt = btrim(p_texto_alt), reserva = null, reservado_ate = null,
         status = case when status = 'falhou' then 'aprovacao' else status end
   where id = p_id and clinica_id = v_clinica and status in ('aprovacao','agendado','falhou');
  if not found then raise exception 'Este post não pode ser editado agora.'; end if;
end $$;

-- p_versao: aprova exatamente o que estava na tela
create or replace function public.marketing_aprovar(p_id uuid, p_versao integer, p_publicar_em timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid := public.marketing_exigir_admin();
  p public.marketing_posts;
  v_texto text;
begin
  select * into p from public.marketing_posts where id = p_id and clinica_id = v_clinica for update;
  if p.id is null or p.status not in ('aprovacao','agendado','falhou') then raise exception 'Este post não pode ser aprovado agora.'; end if;
  if p.versao <> p_versao then raise exception 'O post mudou depois que você abriu a página. Confira de novo antes de aprovar.'; end if;
  if p.midia_caminho is null then raise exception 'Envie a foto ou o vídeo antes de aprovar.'; end if;
  if btrim(p.legenda) = '' then raise exception 'Escreva a legenda antes de aprovar.'; end if;
  if p_publicar_em < now() - interval '5 minutes' then raise exception 'Escolha uma data no futuro.'; end if;
  if p_publicar_em > now() + interval '90 days' then raise exception 'Escolha uma data nos próximos 90 dias.'; end if;
  select btrim(p.legenda) || E'\n\n' || btrim(c.assinatura)
         || case when cardinality(p.hashtags) > 0 then E'\n\n' || array_to_string(p.hashtags, ' ') else '' end
    into v_texto from public.marketing_config c where c.clinica_id = v_clinica;
  if length(v_texto) > 2200 then raise exception 'O texto passou de 2.200 caracteres, o limite do Instagram. Encurte a legenda.'; end if;
  update public.marketing_posts
     set status = 'agendado', aprovado_por = auth.uid(), aprovado_em = now(), texto_final = v_texto,
         publicar_em = coalesce(p_publicar_em, now()), erro = null, tentativas = 0, reserva = null, reservado_ate = null,
         container_id = null, publicando_desde = null, publish_enviado_em = null
   where id = p_id;
end $$;

create or replace function public.marketing_refazer(p_id uuid, p_instrucao text, p_nova_midia boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin();
begin
  update public.marketing_posts
     set status = 'redacao', instrucao = nullif(btrim(p_instrucao), ''), refacoes = 0, tentativas = 0, erro = null, parecer = null,
         reserva = null, reservado_ate = null, aprovado_em = null, aprovado_por = null, texto_final = null,
         midia_caminho = case when p_nova_midia then null else midia_caminho end,
         midia_propria = midia_propria and not coalesce(p_nova_midia, false)
   where id = p_id and clinica_id = v_clinica and status in ('aprovacao','agendado','falhou');
  if not found then raise exception 'Este post não pode ser refeito agora.'; end if;
end $$;

create or replace function public.marketing_descartar(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin();
begin
  update public.marketing_posts set status = 'descartado', reserva = null, reservado_ate = null
   where id = p_id and clinica_id = v_clinica and status not in ('publicando','publicado','descartado');
  if not found then raise exception 'Este post não pode ser descartado agora.'; end if;
end $$;

-- ---------------------------------------------------------------------
-- Rotina (service_role)
-- ---------------------------------------------------------------------
-- Entrega UM trabalho por vez. A reserva vence sozinha se o servidor cair no meio.
create or replace function public.marketing_reservar()
returns table (tipo text, id uuid, clinica uuid, reserva uuid)
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_clinica uuid; v_tipo text; v_reserva uuid := gen_random_uuid();
begin
  update public.marketing_posts p set status = 'falhou', erro = 'O sistema ficou desligado na hora marcada. Escolha outra data.'
   where p.status = 'agendado' and p.publicar_em < now() - interval '24 hours';
  -- caiu várias vezes no mesmo passo: para de insistir (e de gastar)
  update public.marketing_posts p set status = 'falhou', erro = coalesce(p.erro, 'O trabalho foi interrompido várias vezes.')
   where p.status in ('redacao','midia','revisao') and p.tentativas >= 3 and coalesce(p.reservado_ate, '-infinity') < now();
  update public.marketing_pedidos d set status = 'falhou', erro = coalesce(d.erro, 'O trabalho foi interrompido várias vezes.')
   where d.status = 'pendente' and d.tentativas >= 3 and coalesce(d.reservado_ate, '-infinity') < now();

  select p.id, p.clinica_id, p.status into v_id, v_clinica, v_tipo from public.marketing_posts p
   where (p.status in ('redacao','midia','revisao','publicando') or (p.status = 'agendado' and p.publicar_em <= now()))
     and coalesce(p.reservado_ate, '-infinity') < now()
   order by (p.status in ('agendado','publicando')) desc, p.updated_at limit 1 for update skip locked;
  if v_id is not null then
    update public.marketing_posts p set reserva = v_reserva, reservado_ate = now() + interval '10 minutes', tentativas = p.tentativas + 1 where p.id = v_id;
    return query select v_tipo, v_id, v_clinica, v_reserva;
    return;
  end if;

  -- a análise vem antes do plano, que usa as conclusões dela
  select d.id, d.clinica_id, d.tipo into v_id, v_clinica, v_tipo from public.marketing_pedidos d
   where d.status = 'pendente' and coalesce(d.reservado_ate, '-infinity') < now()
     and (d.tipo = 'analise' or not exists (select 1 from public.marketing_pedidos a where a.clinica_id = d.clinica_id and a.tipo = 'analise' and a.status = 'pendente'))
   order by d.created_at limit 1 for update skip locked;
  if v_id is null then return; end if;
  update public.marketing_pedidos d set reserva = v_reserva, reservado_ate = now() + interval '10 minutes', tentativas = d.tentativas + 1 where d.id = v_id;
  return query select v_tipo, v_id, v_clinica, v_reserva;
end $$;

-- Modo automático: uma semana de posts a cada 7 dias, se a fila de aprovação não estiver acumulada
create or replace function public.marketing_semana()
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  create temp table if not exists _mkt_semana (clinica_id uuid, posts integer) on commit drop;
  truncate _mkt_semana;
  insert into _mkt_semana select c.clinica_id, c.posts_semana from public.marketing_config c
   where c.automatico
     and not exists (select 1 from public.marketing_pedidos d where d.clinica_id = c.clinica_id and d.tipo = 'plano' and d.created_at > now() - interval '7 days')
     and (select count(*) from public.marketing_posts p where p.clinica_id = c.clinica_id and p.status = 'aprovacao') < 10;
  insert into public.marketing_pedidos (clinica_id, tipo)
    select s.clinica_id, 'analise' from _mkt_semana s
     where exists (select 1 from public.marketing_posts p where p.clinica_id = s.clinica_id and p.status = 'publicado' and p.metricas is not null)
    on conflict (clinica_id, tipo) where status = 'pendente' do nothing;
  insert into public.marketing_pedidos (clinica_id, tipo, quantidade) select s.clinica_id, 'plano', s.posts from _mkt_semana s
    on conflict (clinica_id, tipo) where status = 'pendente' do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.marketing_gasto_mes(p_clinica uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(a.custo_usd), 0) from public.marketing_atividades a
    join public.clinicas c on c.id = a.clinica_id
   where a.clinica_id = p_clinica and a.created_at >= date_trunc('month', now() at time zone c.fuso_horario) at time zone c.fuso_horario
$$;

-- Anota o gasto ANTES de gerar e devolve o número da anotação. null = passaria do teto do mês.
create or replace function public.marketing_gastar(p_clinica uuid, p_post uuid, p_valor numeric, p_texto text)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_teto numeric; v_id bigint;
begin
  select limite_mensal_usd into v_teto from public.marketing_config where clinica_id = p_clinica for update;
  if v_teto is null or public.marketing_gasto_mes(p_clinica) + p_valor > v_teto then return null; end if;
  insert into public.marketing_atividades (clinica_id, post_id, agente, texto, custo_usd) values (p_clinica, p_post, 'diretor', p_texto, p_valor) returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.marketing_config enable row level security;
alter table public.marketing_instagram enable row level security;
alter table public.marketing_posts enable row level security;
alter table public.marketing_pedidos enable row level security;
alter table public.marketing_atividades enable row level security;
revoke all on public.marketing_config, public.marketing_instagram, public.marketing_posts, public.marketing_pedidos, public.marketing_atividades from anon, authenticated;
grant select, insert, update on public.marketing_config to authenticated;
grant select on public.marketing_posts, public.marketing_pedidos, public.marketing_atividades to authenticated;
grant all on public.marketing_config, public.marketing_instagram, public.marketing_posts, public.marketing_pedidos, public.marketing_atividades to service_role;

drop policy if exists marketing_config_ler on public.marketing_config;
create policy marketing_config_ler on public.marketing_config for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
drop policy if exists marketing_config_criar on public.marketing_config;
create policy marketing_config_criar on public.marketing_config for insert to authenticated
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));
drop policy if exists marketing_config_editar on public.marketing_config;
create policy marketing_config_editar on public.marketing_config for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));
drop policy if exists marketing_posts_ler on public.marketing_posts;
create policy marketing_posts_ler on public.marketing_posts for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
drop policy if exists marketing_pedidos_ler on public.marketing_pedidos;
create policy marketing_pedidos_ler on public.marketing_pedidos for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
drop policy if exists marketing_atividades_ler on public.marketing_atividades;
create policy marketing_atividades_ler on public.marketing_atividades for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

revoke execute on function
  public.marketing_exigir_admin(), public.marketing_posts_conteudo(), public.marketing_reservar(), public.marketing_semana(),
  public.marketing_gasto_mes(uuid), public.marketing_gastar(uuid,uuid,numeric,text)
  from public, anon, authenticated;
grant execute on function
  public.marketing_reservar(), public.marketing_semana(), public.marketing_gasto_mes(uuid), public.marketing_gastar(uuid,uuid,numeric,text)
  to service_role;
revoke execute on function
  public.marketing_pedir(text,text,integer), public.marketing_criar_post(text,text,text,boolean), public.marketing_editar(uuid,text,text[],text),
  public.marketing_aprovar(uuid,integer,timestamptz), public.marketing_refazer(uuid,text,boolean), public.marketing_descartar(uuid)
  from public, anon;
grant execute on function
  public.marketing_pedir(text,text,integer), public.marketing_criar_post(text,text,text,boolean), public.marketing_editar(uuid,text,text[],text),
  public.marketing_aprovar(uuid,integer,timestamptz), public.marketing_refazer(uuid,text,boolean), public.marketing_descartar(uuid)
  to authenticated;
notify pgrst, 'reload schema';

-- >>> 0031_marketing_carrossel.sql
-- =====================================================================
-- 0031 · Equipe de marketing sem Instagram conectado e posts em carrossel
-- =====================================================================
--   * Pedir e criar posts não exige mais a configuração preenchida (teto de US$ 10 por mês até lá).
--   * Aprovar continua exigindo a identificação do profissional.
--   * Carrossel: páginas em "slides" (texto e arquivo); a primeira também fica em midia_caminho.
--   * "Já publiquei": a pessoa publicou pelo aplicativo do Instagram.
-- =====================================================================
alter table public.marketing_posts add column if not exists slides jsonb not null default '[]'::jsonb;
alter table public.marketing_posts add column if not exists foto_capa text;
alter table public.marketing_posts drop constraint if exists marketing_posts_formato_check;
alter table public.marketing_posts add constraint marketing_posts_formato_check check (formato in ('imagem','reel','carrossel'));
alter table public.marketing_posts drop constraint if exists marketing_posts_slides_check;
alter table public.marketing_posts add constraint marketing_posts_slides_check check (jsonb_typeof(slides) = 'array' and jsonb_array_length(slides) <= 10);

create or replace function public.marketing_posts_conteudo()
returns trigger language plpgsql set search_path = public as $$
begin
  if (new.legenda, new.hashtags, new.texto_alt, new.midia_caminho, new.formato, new.slides)
     is distinct from (old.legenda, old.hashtags, old.texto_alt, old.midia_caminho, old.formato, old.slides) then
    if old.status in ('publicando','publicado') then
      raise exception 'Este post já foi para o Instagram e não pode mais ser alterado.';
    end if;
    new.versao := old.versao + 1;
    new.aprovado_por := null; new.aprovado_em := null; new.texto_final := null;
    if new.status = 'agendado' then new.status := 'aprovacao'; end if;
  end if;
  return new;
end $$;

create or replace function public.marketing_pedir(p_tipo text, p_tema text default '', p_quantidade integer default 3)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin(); v_id uuid;
begin
  insert into public.marketing_pedidos (clinica_id, tipo, tema, quantidade)
    values (v_clinica, p_tipo, coalesce(btrim(p_tema), ''), coalesce(p_quantidade, 3))
    on conflict (clinica_id, tipo) where status = 'pendente' do nothing returning id into v_id;
  if v_id is null then raise exception 'A equipe já está fazendo isso. Aguarde terminar.'; end if;
  return v_id;
end $$;

create or replace function public.marketing_criar_post(p_tema text, p_formato text, p_instrucao text, p_midia_propria boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin(); v_id uuid;
begin
  insert into public.marketing_posts (clinica_id, tema, formato, instrucao, midia_propria)
    values (v_clinica, btrim(p_tema), p_formato, nullif(btrim(p_instrucao), ''), coalesce(p_midia_propria, false)) returning id into v_id;
  return v_id;
end $$;

-- p_versao: aprova exatamente o que estava na tela
create or replace function public.marketing_aprovar(p_id uuid, p_versao integer, p_publicar_em timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid := public.marketing_exigir_admin();
  p public.marketing_posts;
  v_texto text;
begin
  select * into p from public.marketing_posts where id = p_id and clinica_id = v_clinica for update;
  if p.id is null or p.status not in ('aprovacao','agendado','falhou') then raise exception 'Este post não pode ser aprovado agora.'; end if;
  if p.versao <> p_versao then raise exception 'O post mudou depois que você abriu a página. Confira de novo antes de aprovar.'; end if;
  if p.midia_caminho is null then raise exception 'Envie a foto ou o vídeo antes de aprovar.'; end if;
  if p.formato = 'carrossel' and (jsonb_array_length(p.slides) < 2 or exists (select 1 from jsonb_array_elements(p.slides) s where coalesce(s->>'caminho', '') = '')) then
    raise exception 'As páginas do carrossel ainda não estão prontas. Peça para a equipe refazer.';
  end if;
  if btrim(p.legenda) = '' then raise exception 'Escreva a legenda antes de aprovar.'; end if;
  if p_publicar_em < now() - interval '5 minutes' then raise exception 'Escolha uma data no futuro.'; end if;
  if p_publicar_em > now() + interval '90 days' then raise exception 'Escolha uma data nos próximos 90 dias.'; end if;
  select btrim(p.legenda) || E'\n\n' || btrim(c.assinatura)
         || case when cardinality(p.hashtags) > 0 then E'\n\n' || array_to_string(p.hashtags, ' ') else '' end
    into v_texto from public.marketing_config c where c.clinica_id = v_clinica;
  if v_texto is null then raise exception 'Preencha a identificação do profissional em Configurar equipe. Ela é obrigatória na publicidade em saúde.'; end if;
  if length(v_texto) > 2200 then raise exception 'O texto passou de 2.200 caracteres, o limite do Instagram. Encurte a legenda.'; end if;
  update public.marketing_posts
     set status = 'agendado', aprovado_por = auth.uid(), aprovado_em = now(), texto_final = v_texto,
         publicar_em = coalesce(p_publicar_em, now()), erro = null, tentativas = 0, reserva = null, reservado_ate = null,
         container_id = null, publicando_desde = null, publish_enviado_em = null
   where id = p_id;
end $$;

-- A pessoa publicou pelo aplicativo: vale como aprovação e tira o post da fila, sem nenhum envio
create or replace function public.marketing_publiquei(p_id uuid, p_versao integer)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.marketing_aprovar(p_id, p_versao, null);
  update public.marketing_posts set status = 'publicado', publicado_em = now() where id = p_id;
end $$;

create or replace function public.marketing_refazer(p_id uuid, p_instrucao text, p_nova_midia boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin();
begin
  update public.marketing_posts
     set status = 'redacao', instrucao = nullif(btrim(p_instrucao), ''), refacoes = 0, tentativas = 0, erro = null, parecer = null,
         reserva = null, reservado_ate = null, aprovado_em = null, aprovado_por = null, texto_final = null,
         midia_caminho = case when p_nova_midia then null else midia_caminho end,
         foto_capa = case when p_nova_midia then null else foto_capa end,
         slides = case when p_nova_midia then '[]'::jsonb else slides end,
         midia_ia = midia_ia and not coalesce(p_nova_midia, false),
         midia_propria = midia_propria and not coalesce(p_nova_midia, false)
   where id = p_id and clinica_id = v_clinica and status in ('aprovacao','agendado','falhou');
  if not found then raise exception 'Este post não pode ser refeito agora.'; end if;
end $$;

-- Anota o gasto ANTES de gerar e devolve o número da anotação. null = passaria do teto do mês.
create or replace function public.marketing_gastar(p_clinica uuid, p_post uuid, p_valor numeric, p_texto text)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_teto numeric; v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_clinica::text, 31)); -- pode ainda não haver linha para travar
  select limite_mensal_usd into v_teto from public.marketing_config where clinica_id = p_clinica;
  if public.marketing_gasto_mes(p_clinica) + p_valor > coalesce(v_teto, 10) then return null; end if;
  insert into public.marketing_atividades (clinica_id, post_id, agente, texto, custo_usd) values (p_clinica, p_post, 'diretor', p_texto, p_valor) returning id into v_id;
  return v_id;
end $$;

revoke execute on function public.marketing_publiquei(uuid,integer) from public, anon;
grant execute on function public.marketing_publiquei(uuid,integer) to authenticated;
notify pgrst, 'reload schema';

-- >>> 0032_aprovar_sem_identificacao.sql
-- =====================================================================
-- 0032 · Aprovar post sem a identificação do profissional
-- =====================================================================
--   * marketing_aprovar e marketing_publiquei continuam exigindo a identificação.
--   * Só quem declara estar ciente (caixa na tela) usa a função nova, e o post guarda isso
--     em sem_identificacao, junto de aprovado_por e aprovado_em.
-- =====================================================================
alter table public.marketing_posts add column if not exists sem_identificacao boolean not null default false;

-- Uso interno: ninguém chama direto
create or replace function public.marketing_aprovar_interno(p_id uuid, p_versao integer, p_publicar_em timestamptz, p_ciente boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid := public.marketing_exigir_admin();
  p public.marketing_posts;
  v_assinatura text;
  v_texto text;
begin
  select * into p from public.marketing_posts where id = p_id and clinica_id = v_clinica for update;
  if p.id is null or p.status not in ('aprovacao','agendado','falhou') then raise exception 'Este post não pode ser aprovado agora.'; end if;
  if p.versao <> p_versao then raise exception 'O post mudou depois que você abriu a página. Confira de novo antes de aprovar.'; end if;
  if p.midia_caminho is null then raise exception 'Envie a foto ou o vídeo antes de aprovar.'; end if;
  if p.formato = 'carrossel' and (jsonb_array_length(p.slides) < 2 or exists (select 1 from jsonb_array_elements(p.slides) s where coalesce(s->>'caminho', '') = '')) then
    raise exception 'As páginas do carrossel ainda não estão prontas. Peça para a equipe refazer.';
  end if;
  if btrim(p.legenda) = '' then raise exception 'Escreva a legenda antes de aprovar.'; end if;
  if p_publicar_em < now() - interval '5 minutes' then raise exception 'Escolha uma data no futuro.'; end if;
  if p_publicar_em > now() + interval '90 days' then raise exception 'Escolha uma data nos próximos 90 dias.'; end if;
  select nullif(btrim(c.assinatura), '') into v_assinatura from public.marketing_config c where c.clinica_id = v_clinica;
  if v_assinatura is null and not coalesce(p_ciente, false) then
    raise exception 'Preencha a identificação do profissional em Configurar equipe. Ela é obrigatória na publicidade em saúde.';
  end if;
  v_texto := concat_ws(E'\n\n', btrim(p.legenda), v_assinatura, nullif(array_to_string(p.hashtags, ' '), ''));
  if length(v_texto) > 2200 then raise exception 'O texto passou de 2.200 caracteres, o limite do Instagram. Encurte a legenda.'; end if;
  update public.marketing_posts
     set status = 'agendado', aprovado_por = auth.uid(), aprovado_em = now(), texto_final = v_texto, sem_identificacao = v_assinatura is null,
         publicar_em = coalesce(p_publicar_em, now()), erro = null, tentativas = 0, reserva = null, reservado_ate = null,
         container_id = null, publicando_desde = null, publish_enviado_em = null
   where id = p_id;
end $$;

create or replace function public.marketing_aprovar(p_id uuid, p_versao integer, p_publicar_em timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.marketing_aprovar_interno(p_id, p_versao, p_publicar_em, false);
end $$;

-- p_ja_publiquei: a pessoa publicou pelo aplicativo; nada entra na fila de envio
create or replace function public.marketing_aprovar_ciente(p_id uuid, p_versao integer, p_publicar_em timestamptz default null, p_ja_publiquei boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.marketing_aprovar_interno(p_id, p_versao, p_publicar_em, true);
  if p_ja_publiquei then
    update public.marketing_posts set status = 'publicado', publicado_em = now() where id = p_id;
  end if;
end $$;

revoke execute on function public.marketing_aprovar_interno(uuid,integer,timestamptz,boolean) from public, anon, authenticated;
revoke execute on function public.marketing_aprovar_ciente(uuid,integer,timestamptz,boolean) from public, anon;
grant execute on function public.marketing_aprovar_ciente(uuid,integer,timestamptz,boolean) to authenticated;
notify pgrst, 'reload schema';

-- >>> 0033_telas_na_vercel.sql
-- =====================================================================
-- 0033 · Telas na Vercel, WhatsApp no computador que fica ligado
-- =====================================================================
--   * As telas deixam pedidos em whatsapp_pedidos; o computador ("motor") atende e responde ali mesmo.
--   * Conteúdo e respostas são cifrados pela aplicação. Só o servidor (service_role) acessa.
--   * Prazos são contados pelo relógio do banco, não pelo de cada máquina.
--   * Cada pedido é entregue a um motor só, uma única vez. Vencido ou cancelado, nunca é executado.
-- =====================================================================
create table if not exists public.whatsapp_pedidos (
  id                uuid primary key default gen_random_uuid(),
  clinica_id        uuid not null references public.clinicas(id) on delete cascade,
  dados_cifrados    text not null,
  status            text not null default 'pendente' check (status in ('pendente','executando','feito','cancelado')),
  resultado_cifrado text,
  created_at        timestamptz not null default now(),
  expira_em         timestamptz not null default now() + interval '20 seconds'
);
create index if not exists whatsapp_pedidos_fila_idx on public.whatsapp_pedidos (created_at) where status = 'pendente';

-- Última situação publicada pelo motor (com o QR code, por isso cifrada)
create table if not exists public.whatsapp_situacao (
  clinica_id     uuid primary key references public.clinicas(id) on delete cascade,
  dados_cifrados text not null
);
-- Uma linha só: quando o motor deu sinal pela última vez
create table if not exists public.whatsapp_motor (
  id       boolean primary key default true check (id),
  visto_em timestamptz not null default now()
);

alter table public.whatsapp_pedidos enable row level security;
alter table public.whatsapp_situacao enable row level security;
alter table public.whatsapp_motor enable row level security;
revoke all on public.whatsapp_pedidos, public.whatsapp_situacao, public.whatsapp_motor from anon, authenticated;

-- Chamada pelo motor a cada 1 a 3 segundos: dá sinal de vida, limpa o que ficou velho e pega os próximos pedidos.
create or replace function public.whatsapp_pedidos_reservar(p_limite integer)
returns table (id uuid, clinica_id uuid, dados_cifrados text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_sinal boolean;
begin
  insert into public.whatsapp_motor as m (id) values (true)
    on conflict (id) do update set visto_em = now() where m.visto_em < now() - interval '15 seconds'
    returning true into v_sinal;
  if v_sinal then delete from public.whatsapp_pedidos p where p.created_at < now() - interval '10 minutes'; end if;
  return query
    with proximos as (
      select p.id from public.whatsapp_pedidos p
       where p.status = 'pendente' and p.expira_em > now()
       order by p.created_at limit p_limite for update skip locked
    ), pegos as (
      update public.whatsapp_pedidos p set status = 'executando' from proximos x where p.id = x.id
      returning p.id, p.clinica_id, p.dados_cifrados, p.created_at
    )
    select g.id, g.clinica_id, g.dados_cifrados from pegos g order by g.created_at;
end $$;

-- true = ninguém tinha começado e agora ninguém começa mais
create or replace function public.whatsapp_pedido_cancelar(p_id uuid)
returns boolean language sql security definer set search_path = public as $$
  with c as (update public.whatsapp_pedidos set status = 'cancelado' where id = p_id and status = 'pendente' returning 1)
  select exists (select 1 from c);
$$;

create or replace function public.whatsapp_situacao_ler(p_clinica uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'vivo', coalesce((select visto_em > now() - interval '60 seconds' from public.whatsapp_motor), false),
    'dados', (select dados_cifrados from public.whatsapp_situacao where clinica_id = p_clinica));
$$;

revoke execute on function public.whatsapp_pedidos_reservar(integer) from public, anon, authenticated;
revoke execute on function public.whatsapp_pedido_cancelar(uuid) from public, anon, authenticated;
revoke execute on function public.whatsapp_situacao_ler(uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_pedidos_reservar(integer), public.whatsapp_pedido_cancelar(uuid), public.whatsapp_situacao_ler(uuid) to service_role;
notify pgrst, 'reload schema';

-- =====================================================================
-- 0034 · Comportamento do assistente de IA
-- =====================================================================
--   * Texto livre do administrador sobre o jeito de falar e agir (tom, emojis, tamanho).
--   * Vale acima do estilo padrão, nunca acima das regras de segurança e de agenda (ver prompt.ts).
-- =====================================================================
alter table public.config_agente
  add column if not exists comportamento text not null default '' check (length(comportamento) <= 3000);
notify pgrst, 'reload schema';
