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
