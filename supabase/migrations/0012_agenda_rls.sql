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
