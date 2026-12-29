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
