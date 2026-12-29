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
