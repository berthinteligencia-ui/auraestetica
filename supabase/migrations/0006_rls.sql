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
