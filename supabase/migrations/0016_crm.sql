-- =====================================================================
-- 0016 · CRM: funil automático, campanhas segmentadas e relatórios
-- =====================================================================
-- Regras de marketing (LGPD):
--   * só recebe campanha quem tem consentimento de MARKETING vigente (o último registro do tipo
--     'marketing' em `consentimentos` é concedido=true) E não pediu opt-out;
--   * a elegibilidade é recalculada no momento do envio (opt-out/revogação depois de iniciar valem);
--   * resposta "SAIR" ativa o opt-out e grava a revogação no registro append-only de consentimentos;
--   * limite diário por clínica e horário silencioso (reaproveita config_lembretes) para reduzir
--     o risco de bloqueio do número (a uazapi não é a API oficial do WhatsApp).
-- =====================================================================

alter table public.config_lembretes
  add column limite_campanha_diario integer not null default 50
  check (limite_campanha_diario between 1 and 1000);

-- ---------------------------------------------------------------------
-- Funil automático: agendou -> "agendado"; concluiu -> "compareceu"/"recorrente"
-- (nunca rebaixa quem já está mais adiante; "perdido" volta ao fluxo ao agendar)
-- ---------------------------------------------------------------------
create or replace function public.funil_mover(p_clinica uuid, p_cliente uuid, p_destino text, p_origens text[])
returns void language sql security definer set search_path = public as $$
  update public.clientes c
     set etapa_funil_id = d.id
    from public.etapas_funil d
   where d.clinica_id = p_clinica and d.slug = p_destino
     and c.id = p_cliente and c.clinica_id = p_clinica
     and c.etapa_funil_id is distinct from d.id
     and (c.etapa_funil_id is null
          or exists (select 1 from public.etapas_funil o where o.id = c.etapa_funil_id and o.slug = any (p_origens)))
$$;

create or replace function public.agendamentos_funil()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_concluidos integer;
begin
  if new.status in ('pre_agendado','confirmado') and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    perform public.funil_mover(new.clinica_id, new.cliente_id, 'agendado', array['novo','em_conversa','perdido']);
  elsif new.status = 'concluido' and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    select count(*) into v_concluidos from public.agendamentos
     where cliente_id = new.cliente_id and clinica_id = new.clinica_id and status = 'concluido';
    if v_concluidos >= 2 then
      perform public.funil_mover(new.clinica_id, new.cliente_id, 'recorrente', array['novo','em_conversa','agendado','compareceu','perdido']);
    else
      perform public.funil_mover(new.clinica_id, new.cliente_id, 'compareceu', array['novo','em_conversa','agendado','perdido']);
    end if;
    update public.clientes set status = 'ativo' where id = new.cliente_id and clinica_id = new.clinica_id and status = 'lead';
  end if;
  return new;
end $$;

create trigger agendamentos_funil_trg
  after insert or update of status on public.agendamentos
  for each row execute function public.agendamentos_funil();

-- ---------------------------------------------------------------------
-- Campanhas
-- ---------------------------------------------------------------------
create table public.campanhas (
  id             uuid primary key default gen_random_uuid(),
  clinica_id     uuid not null references public.clinicas(id) on delete cascade,
  nome           text not null check (length(btrim(nome)) between 1 and 120),
  tipo           text not null check (tipo in ('aniversario','retorno','reativacao','avulsa')),
  mensagem       text not null check (length(btrim(mensagem)) between 1 and 900),
  segmento       jsonb not null default '{}'::jsonb,
  status         text not null default 'rascunho' check (status in ('rascunho','enviando','concluida','cancelada')),
  agendada_para  timestamptz,
  total          integer not null default 0,
  criada_por     uuid references public.usuarios(id),
  iniciada_em    timestamptz,
  concluida_em   timestamptz,
  created_at     timestamptz not null default now(),
  unique (id, clinica_id)
);
create index campanhas_clinica_idx on public.campanhas (clinica_id, created_at desc);

create table public.campanha_destinatarios (
  id           uuid primary key default gen_random_uuid(),
  clinica_id   uuid not null references public.clinicas(id) on delete cascade,
  campanha_id  uuid not null,
  cliente_id   uuid not null,
  status       text not null default 'pendente' check (status in ('pendente','enviando','enviado','falhou','ignorado')),
  reservado_em timestamptz,
  enviado_em   timestamptz,
  mensagem_id  text,
  erro         text,
  unique (campanha_id, cliente_id),
  foreign key (campanha_id, clinica_id) references public.campanhas(id, clinica_id) on delete cascade,
  foreign key (cliente_id, clinica_id)  references public.clientes(id, clinica_id)
);
create index campanha_dest_fila_idx on public.campanha_destinatarios (campanha_id) where status = 'pendente';
create index campanha_dest_envio_idx on public.campanha_destinatarios (clinica_id, enviado_em);

-- Público do segmento + motivo de inelegibilidade (null = pode receber)
create or replace function public.campanha_publico(p_clinica uuid, p_segmento jsonb)
returns table (cliente_id uuid, motivo text)
language plpgsql stable security definer set search_path = public as $$
declare
  v_tz    text;
  v_tags  uuid[] := array(select jsonb_array_elements_text(coalesce(p_segmento->'tag_ids', '[]'::jsonb))::uuid);
  v_status text := nullif(p_segmento->>'status', '');
  v_dias  integer := nullif(p_segmento->>'dias_sem_visita', '')::integer;
  v_aniv  text := nullif(p_segmento->>'aniversario', '');
begin
  select fuso_horario into v_tz from public.clinicas where id = p_clinica;
  return query
  select c.id,
         case when c.marketing_opt_out then 'opt_out'
              when coalesce((select k.concedido from public.consentimentos k
                              where k.cliente_id = c.id and k.tipo = 'marketing'
                              order by k.created_at desc limit 1), false) = false then 'sem_consentimento_marketing'
         end
    from public.clientes c
   where c.clinica_id = p_clinica and c.anonimizado_em is null
     and (v_status is null or c.status = v_status)
     and (cardinality(v_tags) = 0 or exists (select 1 from public.cliente_tags ct where ct.cliente_id = c.id and ct.tag_id = any (v_tags)))
     and (v_dias is null or (
           (select max(a.inicio) from public.agendamentos a where a.cliente_id = c.id and a.status = 'concluido') < now() - make_interval(days => v_dias)
           and not exists (select 1 from public.agendamentos a where a.cliente_id = c.id and a.status in ('pre_agendado','confirmado') and a.inicio > now())))
     and (v_aniv is null or c.data_nascimento is not null and (
           (v_aniv = 'hoje' and to_char(c.data_nascimento, 'MMDD') = to_char(now() at time zone v_tz, 'MMDD'))
        or (v_aniv = 'mes'  and extract(month from c.data_nascimento) = extract(month from (now() at time zone v_tz)))));
end $$;

-- Prévia para o painel (só contagens)
create or replace function public.previa_campanha(p_segmento jsonb)
returns table (total bigint, elegiveis bigint, opt_out bigint, sem_consentimento bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.'; end if;
  return query
  select count(*), count(*) filter (where p.motivo is null),
         count(*) filter (where p.motivo = 'opt_out'),
         count(*) filter (where p.motivo = 'sem_consentimento_marketing')
    from public.campanha_publico(public.auth_clinica_id(), p_segmento) p;
end $$;

create or replace function public.iniciar_campanha(p_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  c public.campanhas;
  v_n integer;
begin
  if not public.tem_papel('admin') then raise exception 'Sem permissão.'; end if;
  select * into c from public.campanhas where id = p_id and clinica_id = public.auth_clinica_id() for update;
  if not found then raise exception 'Campanha não encontrada.'; end if;
  if c.status <> 'rascunho' then raise exception 'Só campanhas em rascunho podem ser iniciadas.'; end if;
  if not exists (select 1 from public.whatsapp_config where clinica_id = c.clinica_id) then
    raise exception 'Conecte o WhatsApp antes de iniciar uma campanha.';
  end if;
  insert into public.campanha_destinatarios (clinica_id, campanha_id, cliente_id)
    select c.clinica_id, c.id, p.cliente_id from public.campanha_publico(c.clinica_id, c.segmento) p
     where p.motivo is null
     limit 2000;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'Nenhum cliente elegível (é preciso consentimento de marketing e não ter pedido opt-out).'; end if;
  update public.campanhas set status = 'enviando', total = v_n, iniciada_em = now() where id = c.id;
  return v_n;
end $$;

create or replace function public.cancelar_campanha(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin') then raise exception 'Sem permissão.'; end if;
  update public.campanhas set status = 'cancelada', concluida_em = now()
   where id = p_id and clinica_id = public.auth_clinica_id() and status in ('rascunho','enviando');
  if not found then raise exception 'Campanha não encontrada ou já encerrada.'; end if;
  update public.campanha_destinatarios set status = 'ignorado', erro = 'campanha_cancelada'
   where campanha_id = p_id and status = 'pendente';
end $$;

-- Reserva destinatários devidos (service_role). Recalcula a elegibilidade a cada envio.
create or replace function public.campanhas_reservar(p_limite integer default 10)
returns table (destinatario_id uuid, clinica uuid, telefone text, nome_cliente text, mensagem text)
language plpgsql security definer set search_path = public as $$
declare
  v_clin record;
  v_ids uuid[] := '{}';
  v_lote uuid[];
  v_resta integer := greatest(p_limite, 0);
  v_usados integer;
  v_pode integer;
  v_tz text;
begin
  -- travados em 'enviando': não reenvia (mesma política dos lembretes)
  update public.campanha_destinatarios set status = 'falhou', erro = 'interrompido'
   where status = 'enviando' and reservado_em < now() - interval '10 minutes';

  -- (a elegibilidade é recalculada por clínica dentro do laço abaixo)
  update public.campanha_destinatarios d set status = 'ignorado', erro = 'cliente_anonimizado'
    from public.clientes c
   where c.id = d.cliente_id and d.status = 'pendente' and c.anonimizado_em is not null;

  for v_clin in
    select distinct d.clinica_id
      from public.campanha_destinatarios d
      join public.campanhas ca on ca.id = d.campanha_id and ca.status = 'enviando'
                              and (ca.agendada_para is null or ca.agendada_para <= now())
     where d.status = 'pendente'
       and exists (select 1 from public.whatsapp_config w where w.clinica_id = d.clinica_id)
  loop
    exit when v_resta <= 0;
    -- quem deixou de ser elegível desde o início da campanha (opt-out, revogação) não recebe
    update public.campanha_destinatarios d set status = 'ignorado', erro = p.motivo
      from public.campanha_publico(v_clin.clinica_id, '{}'::jsonb) p
     where d.clinica_id = v_clin.clinica_id and d.status = 'pendente' and p.cliente_id = d.cliente_id and p.motivo is not null;
    select fuso_horario into v_tz from public.clinicas where id = v_clin.clinica_id;
    -- horário silencioso
    if exists (select 1 from public.config_lembretes l
                where l.clinica_id = v_clin.clinica_id
                  and public.lembretes_ajustar(v_tz, now(), l.silencioso_inicio, l.silencioso_fim, 'postergar') <> now()) then
      continue;
    end if;
    select count(*) into v_usados from public.campanha_destinatarios d
     where d.clinica_id = v_clin.clinica_id and (d.status = 'enviando' or d.enviado_em > now() - interval '24 hours');
    select least(v_resta, greatest(coalesce((select l.limite_campanha_diario from public.config_lembretes l where l.clinica_id = v_clin.clinica_id), 50) - v_usados, 0))
      into v_pode;
    if v_pode <= 0 then continue; end if;

    select coalesce(array_agg(x.id), '{}') into v_lote from (
      select d.id from public.campanha_destinatarios d
        join public.campanhas ca on ca.id = d.campanha_id and ca.status = 'enviando'
                                and (ca.agendada_para is null or ca.agendada_para <= now())
       where d.clinica_id = v_clin.clinica_id and d.status = 'pendente'
       order by d.id limit v_pode for update of d skip locked) x;
    v_ids := v_ids || v_lote;
    v_resta := v_resta - coalesce(cardinality(v_lote), 0);
  end loop;

  update public.campanha_destinatarios set status = 'enviando', reservado_em = now() where id = any (v_ids);

  -- encerra campanhas sem nada a enviar
  update public.campanhas ca set status = 'concluida', concluida_em = now()
   where ca.status = 'enviando'
     and not exists (select 1 from public.campanha_destinatarios d where d.campanha_id = ca.id and d.status in ('pendente','enviando'));

  return query
  select d.id, d.clinica_id, c.telefone_e164, c.nome, ca.mensagem
    from public.campanha_destinatarios d
    join public.campanhas ca on ca.id = d.campanha_id
    join public.clientes c on c.id = d.cliente_id
   where d.id = any (v_ids);
end $$;

create or replace function public.campanhas_marcar(p_id uuid, p_ok boolean, p_erro text default null, p_mensagem_id text default null)
returns void language sql security definer set search_path = public as $$
  update public.campanha_destinatarios
     set status = case when p_ok then 'enviado' else 'falhou' end,
         enviado_em = case when p_ok then now() else enviado_em end,
         mensagem_id = p_mensagem_id, erro = left(p_erro, 300)
   where id = p_id and status = 'enviando'
$$;

-- "SAIR": opt-out + revogação registrada (append-only). Devolve quantos clientes foram afetados.
create or replace function public.registrar_optout_marketing(p_clinica uuid, p_telefones text[])
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_n integer := 0;
  r record;
begin
  for r in select id from public.clientes
            where clinica_id = p_clinica and telefone_e164 = any (p_telefones) and anonimizado_em is null and not marketing_opt_out
  loop
    update public.clientes set marketing_opt_out = true, marketing_opt_out_em = now() where id = r.id;
    insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal)
      values (p_clinica, r.id, 'marketing', false, 'opt-out-whatsapp', 'whatsapp');
    v_n := v_n + 1;
  end loop;
  update public.campanha_destinatarios d set status = 'ignorado', erro = 'opt_out'
    from public.clientes c
   where c.id = d.cliente_id and c.clinica_id = p_clinica and c.telefone_e164 = any (p_telefones) and d.status = 'pendente';
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- Relatórios (SECURITY INVOKER: a RLS do usuário que consulta é que vale)
-- ---------------------------------------------------------------------
create or replace function public.relatorio_funil()
returns table (etapa_id uuid, slug text, nome text, ordem integer, cor text, total bigint)
language sql stable security invoker set search_path = public as $$
  select e.id, e.slug, e.nome, e.ordem, e.cor, count(c.id)
    from public.etapas_funil e
    left join public.clientes c on c.etapa_funil_id = e.id and c.anonimizado_em is null
   group by e.id, e.slug, e.nome, e.ordem, e.cor
   order by e.ordem
$$;

create or replace function public.relatorio_origem(p_de date, p_ate date)
returns table (origem text, total bigint)
language sql stable security invoker set search_path = public as $$
  select coalesce(nullif(btrim(c.origem), ''), 'Não informada'), count(*)
    from public.clientes c
    cross join (select fuso_horario as tz from public.clinicas where id = public.auth_clinica_id()) z
   where c.anonimizado_em is null
     and c.created_at >= (p_de::timestamp at time zone z.tz)
     and c.created_at <  ((p_ate + 1)::timestamp at time zone z.tz)
   group by 1 order by 2 desc, 1
$$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.campanhas enable row level security;
alter table public.campanha_destinatarios enable row level security;
revoke all on public.campanhas, public.campanha_destinatarios from anon;
revoke insert, update, delete, truncate on public.campanha_destinatarios from authenticated;

create policy campanhas_ler on public.campanhas for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy campanhas_escrever on public.campanhas for insert to authenticated
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin') and status = 'rascunho');
create policy campanhas_editar on public.campanhas for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin') and status = 'rascunho')
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin') and status = 'rascunho');
create policy campanhas_excluir on public.campanhas for delete to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin') and status = 'rascunho');
create policy campanha_dest_ler on public.campanha_destinatarios for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

-- Internas: só service_role
revoke execute on function
  public.funil_mover(uuid,uuid,text,text[]), public.agendamentos_funil(),
  public.campanha_publico(uuid,jsonb), public.campanhas_reservar(integer),
  public.campanhas_marcar(uuid,boolean,text,text), public.registrar_optout_marketing(uuid,text[])
  from public, anon, authenticated;
grant execute on function
  public.campanhas_reservar(integer), public.campanhas_marcar(uuid,boolean,text,text),
  public.registrar_optout_marketing(uuid,text[]), public.campanha_publico(uuid,jsonb)
  to service_role;

-- Painel: autenticados (anon nunca)
revoke execute on function public.previa_campanha(jsonb), public.iniciar_campanha(uuid), public.cancelar_campanha(uuid),
  public.relatorio_funil(), public.relatorio_origem(date,date) from public, anon;
grant execute on function public.previa_campanha(jsonb), public.iniciar_campanha(uuid), public.cancelar_campanha(uuid),
  public.relatorio_funil(), public.relatorio_origem(date,date) to authenticated;
