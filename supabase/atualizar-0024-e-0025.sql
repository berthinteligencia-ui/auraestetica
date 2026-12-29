-- Atualização única: junta as migrations 0024 e 0025. Rode tudo de uma vez, uma vez só.
begin;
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
commit;
