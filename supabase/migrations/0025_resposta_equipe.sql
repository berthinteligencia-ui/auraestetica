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
