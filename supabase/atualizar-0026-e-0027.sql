-- Atualização 0026 e 0027. Rode tudo de uma vez. Se já rodou uma versão anterior, rode de novo: não tem problema.
begin;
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
commit;
