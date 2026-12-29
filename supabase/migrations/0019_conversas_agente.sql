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
