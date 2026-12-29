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
