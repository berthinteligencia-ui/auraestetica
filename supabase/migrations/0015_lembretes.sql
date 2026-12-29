-- =====================================================================
-- 0015 · Lembretes automáticos (módulo 8)
-- =====================================================================
-- Fila de envio no próprio Postgres: um job por (agendamento, horário).
--   * Trigger em agendamentos cria/recalcula/apaga os jobs pendentes.
--   * lembretes_reservar() entrega os devidos com FOR UPDATE SKIP LOCKED e marca
--     'enviando' — entrega AT-MOST-ONCE: nada é reenviado sozinho (lembrete duplicado
--     é pior que lembrete perdido); falhas ficam visíveis para reenvio manual.
--   * Respostas do cliente (1 confirmar · 2 remarcar · 3 cancelar) chegam pelo webhook
--     da uazapi e são aplicadas por lembretes_processar_resposta().
-- =====================================================================

create table public.config_lembretes (
  clinica_id         uuid primary key references public.clinicas(id) on delete cascade,
  ativo              boolean not null default false,          -- só liga depois de conectar o WhatsApp
  silencioso_inicio  time not null default '21:00',
  silencioso_fim     time not null default '07:00',
  pesquisa_dias      integer check (pesquisa_dias between 0 and 90),   -- null = sem pesquisa de satisfação
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create trigger config_lembretes_updated_at before update on public.config_lembretes
  for each row execute function public.set_updated_at();

create table public.regras_lembrete (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references public.clinicas(id) on delete cascade,
  servico_id       uuid,                                       -- null = toda a clínica
  antecedencia_min integer not null check (antecedencia_min between 5 and 10080),
  ativo            boolean not null default true,
  created_at       timestamptz not null default now(),
  unique (id, clinica_id),
  foreign key (servico_id, clinica_id) references public.servicos(id, clinica_id) on delete cascade
);
create unique index regras_lembrete_uq on public.regras_lembrete
  (clinica_id, coalesce(servico_id, '00000000-0000-0000-0000-000000000000'::uuid), antecedencia_min);

create table public.templates_mensagem (
  id          uuid primary key default gen_random_uuid(),
  clinica_id  uuid not null references public.clinicas(id) on delete cascade,
  tipo        text not null check (tipo in ('lembrete','pesquisa')),
  corpo       text not null check (length(btrim(corpo)) > 0 and length(corpo) <= 1000),
  ativo       boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (clinica_id, tipo)
);
create trigger templates_mensagem_updated_at before update on public.templates_mensagem
  for each row execute function public.set_updated_at();

create table public.lembretes (
  id              uuid primary key default gen_random_uuid(),
  clinica_id      uuid not null references public.clinicas(id) on delete cascade,
  agendamento_id  uuid not null,
  cliente_id      uuid not null,
  tipo            text not null default 'lembrete' check (tipo in ('lembrete','pesquisa')),
  regra_id        uuid references public.regras_lembrete(id) on delete set null,
  enviar_em       timestamptz not null,
  status          text not null default 'pendente'
                  check (status in ('pendente','enviando','enviado','falhou','ignorado')),
  tentativas      integer not null default 0,
  reservado_em    timestamptz,
  enviado_em      timestamptz,
  mensagem_id     text,
  erro            text,
  resposta        text check (resposta in ('confirmou','remarcar','cancelou','nota','superada')),  -- superada: outro lembrete da mesma consulta já foi respondido
  resposta_em     timestamptz,
  resposta_nota   smallint check (resposta_nota between 0 and 10),
  resolvido_em    timestamptz,                                 -- pendência "remarcar" tratada pela recepção
  resolvido_por   uuid references public.usuarios(id),
  created_at      timestamptz not null default now(),
  foreign key (agendamento_id, clinica_id) references public.agendamentos(id, clinica_id) on delete cascade,
  foreign key (cliente_id, clinica_id)     references public.clientes(id, clinica_id)
);
create unique index lembretes_uq on public.lembretes (agendamento_id, tipo, enviar_em);
create index lembretes_devidos_idx on public.lembretes (enviar_em) where status = 'pendente';
create index lembretes_clinica_idx on public.lembretes (clinica_id, enviar_em desc);
create index lembretes_cliente_idx on public.lembretes (cliente_id, enviado_em desc);

-- ---------------------------------------------------------------------
-- Provisionamento por clínica (config + regras 24h/2h + modelos)
-- ---------------------------------------------------------------------
create or replace function public.provisionar_lembretes_clinica(p_clinica uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.config_lembretes (clinica_id) values (p_clinica) on conflict do nothing;
  insert into public.regras_lembrete (clinica_id, antecedencia_min)
    values (p_clinica, 1440), (p_clinica, 120) on conflict do nothing;
  insert into public.templates_mensagem (clinica_id, tipo, corpo) values
    (p_clinica, 'lembrete',
     E'Olá, {nome_cliente}! Lembrete da sua consulta:\n*{servico}* com {profissional}\n📅 {data} às {hora}\n📍 {endereco}\n{orientacoes_preparo}\n\nResponda *1* para confirmar, *2* para remarcar ou *3* para cancelar.'),
    (p_clinica, 'pesquisa',
     E'Olá, {nome_cliente}! Como foi o seu atendimento de {servico}? Responda com uma nota de 0 a 10. Obrigado!')
  on conflict do nothing;
end $$;

create or replace function public.provisionar_lembretes_trg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.provisionar_lembretes_clinica(new.id);
  return new;
end $$;
create trigger clinicas_lembretes after insert on public.clinicas
  for each row execute function public.provisionar_lembretes_trg();

select public.provisionar_lembretes_clinica(id) from public.clinicas;

-- ---------------------------------------------------------------------
-- Horário silencioso (no fuso da clínica). 'antecipar' = último horário permitido
-- ANTES da janela; 'postergar' = primeiro horário permitido DEPOIS dela.
-- ---------------------------------------------------------------------
create or replace function public.lembretes_ajustar(
  p_tz text, p_quando timestamptz, p_ini time, p_fim time, p_modo text
) returns timestamptz language plpgsql stable set search_path = public as $$
declare
  v_local timestamp := p_quando at time zone p_tz;
  v_hora  time := v_local::time;
  v_dia   date := v_local::date;
  v_quieto boolean;
begin
  if p_ini = p_fim then return p_quando; end if;   -- sem janela silenciosa
  v_quieto := case when p_ini > p_fim then (v_hora >= p_ini or v_hora < p_fim)
                   else (v_hora >= p_ini and v_hora < p_fim) end;
  if not v_quieto then return p_quando; end if;
  if p_modo = 'antecipar' then
    if p_ini > p_fim and v_hora < p_fim then v_dia := v_dia - 1; end if;
    return (v_dia + p_ini) at time zone p_tz;
  end if;
  if p_ini > p_fim and v_hora >= p_ini then v_dia := v_dia + 1; end if;
  return (v_dia + p_fim) at time zone p_tz;
end $$;

-- ---------------------------------------------------------------------
-- Geração/recálculo dos jobs de um agendamento
-- ---------------------------------------------------------------------
create or replace function public.lembretes_gerar(p_agendamento uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  a public.agendamentos;
  cfg public.config_lembretes;
  v_tz text;
  v_tem_servico boolean;
  r record;
  v_quando timestamptz;
begin
  select * into a from public.agendamentos where id = p_agendamento;
  if not found then return; end if;

  -- recalcular = apagar os pendentes e recriar (os já enviados ficam como histórico)
  delete from public.lembretes where agendamento_id = a.id and tipo = 'lembrete' and status = 'pendente';

  select * into cfg from public.config_lembretes where clinica_id = a.clinica_id;
  if not found or not cfg.ativo then return; end if;
  if a.status not in ('pre_agendado','confirmado') or a.inicio <= now() then return; end if;

  select fuso_horario into v_tz from public.clinicas where id = a.clinica_id;
  -- regras do serviço têm prioridade; sem elas, valem as da clínica
  select exists (select 1 from public.regras_lembrete
                  where clinica_id = a.clinica_id and servico_id = a.servico_id and ativo)
    into v_tem_servico;

  for r in
    select id, antecedencia_min from public.regras_lembrete
     where clinica_id = a.clinica_id and ativo
       and (case when v_tem_servico then servico_id = a.servico_id else servico_id is null end)
  loop
    v_quando := public.lembretes_ajustar(
      v_tz, a.inicio - make_interval(mins => r.antecedencia_min),
      cfg.silencioso_inicio, cfg.silencioso_fim, 'antecipar');
    -- se o horário (já ajustado) passou, o lembrete não é enviado atrasado
    if v_quando > now() and v_quando < a.inicio then
      insert into public.lembretes (clinica_id, agendamento_id, cliente_id, tipo, regra_id, enviar_em)
        values (a.clinica_id, a.id, a.cliente_id, 'lembrete', r.id, v_quando)
        on conflict do nothing;
    end if;
  end loop;
end $$;

create or replace function public.agendamentos_lembretes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  cfg public.config_lembretes;
  v_tz text;
begin
  if new.status in ('cancelado','faltou','concluido') then
    delete from public.lembretes where agendamento_id = new.id and tipo = 'lembrete' and status = 'pendente';
    if new.status = 'concluido' and (tg_op = 'INSERT' or old.status <> 'concluido') then
      select * into cfg from public.config_lembretes where clinica_id = new.clinica_id;
      if found and cfg.ativo and cfg.pesquisa_dias is not null then
        select fuso_horario into v_tz from public.clinicas where id = new.clinica_id;
        insert into public.lembretes (clinica_id, agendamento_id, cliente_id, tipo, enviar_em)
          values (new.clinica_id, new.id, new.cliente_id, 'pesquisa',
                  public.lembretes_ajustar(v_tz, now() + make_interval(days => cfg.pesquisa_dias),
                                           cfg.silencioso_inicio, cfg.silencioso_fim, 'postergar'))
          on conflict do nothing;
      end if;
    end if;
  else
    perform public.lembretes_gerar(new.id);
  end if;
  return new;
end $$;

create trigger agendamentos_lembretes_trg
  after insert or update of inicio, status on public.agendamentos
  for each row execute function public.agendamentos_lembretes();

-- Regras/configuração mudaram: recalcula os jobs de toda a clínica (futuros)
create or replace function public.lembretes_recalcular(p_clinica uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_n integer := 0;
begin
  for v_id in select id from public.agendamentos
               where clinica_id = p_clinica and inicio > now() and status in ('pre_agendado','confirmado')
  loop
    perform public.lembretes_gerar(v_id);
    v_n := v_n + 1;
  end loop;
  -- sem configuração ativa, nada fica pendente
  delete from public.lembretes l using public.config_lembretes c
   where c.clinica_id = l.clinica_id and not c.ativo and l.clinica_id = p_clinica and l.status = 'pendente';
  return v_n;
end $$;

-- Jobs para os agendamentos que já existem
select public.lembretes_gerar(id) from public.agendamentos
 where inicio > now() and status in ('pre_agendado','confirmado');

-- ---------------------------------------------------------------------
-- Reserva dos jobs devidos (service_role)
-- ---------------------------------------------------------------------
create or replace function public.lembretes_reservar(p_limite integer default 20)
returns table (
  id uuid, clinica_id uuid, tipo text, agendamento_id uuid, telefone text, nome_cliente text,
  servico text, profissional text, inicio timestamptz, fuso text, endereco jsonb,
  orientacoes text, corpo text
)
language plpgsql security definer set search_path = public as $$
begin
  -- travados em 'enviando' (processo caiu no meio): NÃO reenvia; fica como falha visível
  update public.lembretes l set status = 'falhou', erro = 'interrompido'
   where l.status = 'enviando' and l.reservado_em < now() - interval '10 minutes';

  -- descarta o que não deve mais ser enviado
  update public.lembretes l set status = 'ignorado',
         erro = case
           when cl.anonimizado_em is not null then 'cliente_anonimizado'
           when (select c2.concedido from public.consentimentos c2
                  where c2.cliente_id = l.cliente_id and c2.tipo = 'whatsapp'
                  order by c2.created_at desc limit 1) = false then 'sem_consentimento_whatsapp'
           else 'consulta_invalida_ou_atrasada' end
    from public.agendamentos a, public.clientes cl
   where a.id = l.agendamento_id and cl.id = l.cliente_id
     and l.status = 'pendente' and l.enviar_em <= now()
     and (   (l.tipo = 'lembrete' and (a.status not in ('pre_agendado','confirmado') or a.inicio < now() + interval '15 minutes'))
          or (l.tipo = 'pesquisa' and a.status <> 'concluido')
          or l.enviar_em < now() - interval '1 day'
          or cl.anonimizado_em is not null
          or (select c2.concedido from public.consentimentos c2
               where c2.cliente_id = l.cliente_id and c2.tipo = 'whatsapp'
               order by c2.created_at desc limit 1) = false);

  return query
  with cand as (
    select l.id from public.lembretes l
      join public.config_lembretes cfg on cfg.clinica_id = l.clinica_id and cfg.ativo
     where l.status = 'pendente' and l.enviar_em <= now()
       and exists (select 1 from public.whatsapp_config w where w.clinica_id = l.clinica_id)
     order by l.enviar_em
     limit greatest(p_limite, 0)
     for update of l skip locked
  ), marcados as (
    update public.lembretes l
       set status = 'enviando', tentativas = l.tentativas + 1, reservado_em = now()
      from cand where l.id = cand.id
    returning l.*
  )
  select m.id, m.clinica_id, m.tipo, m.agendamento_id, c.telefone_e164, c.nome, s.nome, p.nome,
         a.inicio, cl.fuso_horario, cl.endereco, s.orientacoes_preparo, t.corpo
    from marcados m
    join public.agendamentos a on a.id = m.agendamento_id
    join public.clientes c on c.id = m.cliente_id
    join public.servicos s on s.id = a.servico_id
    join public.profissionais p on p.id = a.profissional_id
    join public.clinicas cl on cl.id = m.clinica_id
    left join public.templates_mensagem t on t.clinica_id = m.clinica_id and t.tipo = m.tipo and t.ativo;
end $$;

create or replace function public.lembretes_marcar(
  p_id uuid, p_ok boolean, p_erro text default null, p_mensagem_id text default null
) returns void language sql security definer set search_path = public as $$
  update public.lembretes
     set status = case when p_ok then 'enviado' else 'falhou' end,
         enviado_em = case when p_ok then now() else enviado_em end,
         mensagem_id = p_mensagem_id,
         erro = left(p_erro, 300)
   where id = p_id and status = 'enviando'
$$;

-- ---------------------------------------------------------------------
-- Resposta do cliente (service_role). p_acao: confirmar | remarcar | cancelar | nota
-- ---------------------------------------------------------------------
create or replace function public.lembretes_processar_resposta(
  p_clinica uuid, p_telefones text[], p_acao text, p_nota integer default null
) returns table (resultado text, agendamento_id uuid, nome_cliente text, inicio timestamptz, fuso text)
language plpgsql security definer set search_path = public as $$
declare
  c public.clientes;
  l public.lembretes;
  a public.agendamentos;
  v_tz text;
begin
  select * into c from public.clientes
   where clinica_id = p_clinica and telefone_e164 = any (p_telefones) and anonimizado_em is null
   limit 1;
  if not found then return query select 'cliente_nao_encontrado'::text, null::uuid, null::text, null::timestamptz, null::text; return; end if;
  select fuso_horario into v_tz from public.clinicas where id = p_clinica;

  if p_acao = 'nota' then
    select * into l from public.lembretes x
     where x.cliente_id = c.id and x.tipo = 'pesquisa' and x.status = 'enviado' and x.resposta is null
       and x.enviado_em > now() - interval '7 days'
     order by x.enviado_em desc limit 1 for update;
    if not found or p_nota is null or p_nota not between 0 and 10 then
      return query select 'sem_pesquisa'::text, null::uuid, c.nome, null::timestamptz, v_tz; return;
    end if;
    update public.lembretes set resposta = 'nota', resposta_nota = p_nota, resposta_em = now() where id = l.id;
    return query select 'nota_registrada'::text, l.agendamento_id, c.nome, null::timestamptz, v_tz; return;
  end if;

  if p_acao not in ('confirmar','remarcar','cancelar') then
    return query select 'acao_invalida'::text, null::uuid, c.nome, null::timestamptz, v_tz; return;
  end if;

  select x.* into l from public.lembretes x
    join public.agendamentos ag on ag.id = x.agendamento_id
   where x.cliente_id = c.id and x.tipo = 'lembrete' and x.status = 'enviado' and x.resposta is null
     and x.enviado_em > now() - interval '48 hours'
     and ag.inicio > now() and ag.status in ('pre_agendado','confirmado')
   order by x.enviado_em desc limit 1 for update of x;
  if not found then
    return query select 'sem_lembrete'::text, null::uuid, c.nome, null::timestamptz, v_tz; return;
  end if;
  select * into a from public.agendamentos where id = l.agendamento_id;

  if p_acao = 'confirmar' then
    if a.status = 'confirmado' then
      update public.lembretes set resposta = 'confirmou', resposta_em = now() where id = l.id;
      update public.lembretes lx set resposta = 'superada', resposta_em = now()
       where lx.agendamento_id = a.id and lx.tipo = 'lembrete' and lx.id <> l.id and lx.status = 'enviado' and lx.resposta is null;
      return query select 'ja_confirmado'::text, a.id, c.nome, a.inicio, v_tz; return;
    end if;
    -- a resposta NÃO substitui o sinal: pré-agendamento aguardando pagamento não confirma
    if a.expira_em is not null then
      return query select 'sinal_pendente'::text, a.id, c.nome, a.inicio, v_tz; return;
    end if;
    perform public.agenda_status(p_clinica, a.id, 'confirmado', null);
    update public.lembretes set resposta = 'confirmou', resposta_em = now() where id = l.id;
    update public.lembretes lx set resposta = 'superada', resposta_em = now()
     where lx.agendamento_id = a.id and lx.tipo = 'lembrete' and lx.id <> l.id and lx.status = 'enviado' and lx.resposta is null;
    return query select 'confirmado'::text, a.id, c.nome, a.inicio, v_tz; return;
  elsif p_acao = 'cancelar' then
    perform public.agenda_status(p_clinica, a.id, 'cancelado', 'cancelado_pelo_cliente');
    update public.lembretes set resposta = 'cancelou', resposta_em = now() where id = l.id;
    update public.lembretes lx set resposta = 'superada', resposta_em = now()
     where lx.agendamento_id = a.id and lx.tipo = 'lembrete' and lx.id <> l.id and lx.status = 'enviado' and lx.resposta is null;
    return query select 'cancelado'::text, a.id, c.nome, a.inicio, v_tz; return;
  else
    update public.lembretes set resposta = 'remarcar', resposta_em = now() where id = l.id;
    update public.lembretes lx set resposta = 'superada', resposta_em = now()
     where lx.agendamento_id = a.id and lx.tipo = 'lembrete' and lx.id <> l.id and lx.status = 'enviado' and lx.resposta is null;
    return query select 'remarcar'::text, a.id, c.nome, a.inicio, v_tz; return;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Funções para o painel (validam o papel do usuário logado)
-- ---------------------------------------------------------------------
create or replace function public.reenviar_lembrete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  l public.lembretes;
  a public.agendamentos;
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.'; end if;
  select * into l from public.lembretes where id = p_id and clinica_id = public.auth_clinica_id() for update;
  if not found then raise exception 'Lembrete não encontrado.'; end if;
  if l.status not in ('falhou','ignorado','enviado') then
    raise exception 'Só é possível reenviar lembretes enviados, ignorados ou com falha.';
  end if;
  select * into a from public.agendamentos where id = l.agendamento_id;
  if l.tipo = 'lembrete' and (a.status not in ('pre_agendado','confirmado') or a.inicio <= now()) then
    raise exception 'A consulta já passou ou foi encerrada: não há o que lembrar.';
  end if;
  -- novo job (o antigo continua como histórico); enviar_em diferente respeita a unicidade
  insert into public.lembretes (clinica_id, agendamento_id, cliente_id, tipo, regra_id, enviar_em)
    values (l.clinica_id, l.agendamento_id, l.cliente_id, l.tipo, l.regra_id, now());
end $$;

create or replace function public.resolver_pendencia_lembrete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.'; end if;
  update public.lembretes set resolvido_em = now(), resolvido_por = auth.uid()
   where id = p_id and clinica_id = public.auth_clinica_id() and resposta = 'remarcar' and resolvido_em is null;
  if not found then raise exception 'Pendência não encontrada.'; end if;
end $$;

create or replace function public.recalcular_lembretes()
returns integer language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin') then raise exception 'Sem permissão.'; end if;
  return public.lembretes_recalcular(public.auth_clinica_id());
end $$;

-- ---------------------------------------------------------------------
-- Relatório: taxa de confirmação e faltas (RLS do chamador via SECURITY INVOKER)
-- ---------------------------------------------------------------------
create or replace function public.relatorio_confirmacao(p_de date, p_ate date)
returns table (servico_id uuid, servico text, profissional_id uuid, profissional text,
               total bigint, confirmados bigint, concluidos bigint, faltas bigint, cancelados bigint)
language sql stable security invoker set search_path = public as $$
  select s.id, s.nome, p.id, p.nome,
         count(*),
         count(*) filter (where a.status in ('confirmado','em_atendimento','concluido') or a.confirmado_em is not null),
         count(*) filter (where a.status = 'concluido'),
         count(*) filter (where a.status = 'faltou'),
         count(*) filter (where a.status = 'cancelado')
    from public.agendamentos a
    join public.servicos s on s.id = a.servico_id
    join public.profissionais p on p.id = a.profissional_id
    cross join (select fuso_horario as tz from public.clinicas where id = public.auth_clinica_id()) c
   where a.inicio >= (p_de::timestamp at time zone c.tz)
     and a.inicio <  ((p_ate + 1)::timestamp at time zone c.tz)
   group by s.id, s.nome, p.id, p.nome
   order by s.nome, p.nome
$$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.config_lembretes enable row level security;
alter table public.regras_lembrete  enable row level security;
alter table public.templates_mensagem enable row level security;
alter table public.lembretes        enable row level security;
revoke all on public.config_lembretes, public.regras_lembrete, public.templates_mensagem, public.lembretes from anon;
revoke insert, update, delete, truncate on public.lembretes from authenticated;

create policy config_lembretes_ler on public.config_lembretes for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy config_lembretes_atualizar on public.config_lembretes for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

create policy regras_lembrete_ler on public.regras_lembrete for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy regras_lembrete_escrever on public.regras_lembrete for all to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

create policy templates_mensagem_ler on public.templates_mensagem for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy templates_mensagem_escrever on public.templates_mensagem for all to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));

create policy lembretes_ler on public.lembretes for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

-- Funções internas: só service_role
revoke execute on function
  public.provisionar_lembretes_clinica(uuid), public.provisionar_lembretes_trg(),
  public.lembretes_ajustar(text,timestamptz,time,time,text), public.lembretes_gerar(uuid),
  public.agendamentos_lembretes(), public.lembretes_recalcular(uuid),
  public.lembretes_reservar(integer), public.lembretes_marcar(uuid,boolean,text,text),
  public.lembretes_processar_resposta(uuid,text[],text,integer)
  from public, anon, authenticated;
grant execute on function
  public.lembretes_ajustar(text,timestamptz,time,time,text), public.lembretes_gerar(uuid),
  public.lembretes_recalcular(uuid), public.lembretes_reservar(integer),
  public.lembretes_marcar(uuid,boolean,text,text),
  public.lembretes_processar_resposta(uuid,text[],text,integer)
  to service_role;

-- Funções do painel: autenticados (anon nunca)
revoke execute on function public.reenviar_lembrete(uuid), public.resolver_pendencia_lembrete(uuid),
  public.recalcular_lembretes(), public.relatorio_confirmacao(date,date) from public, anon;
grant execute on function public.reenviar_lembrete(uuid), public.resolver_pendencia_lembrete(uuid),
  public.recalcular_lembretes(), public.relatorio_confirmacao(date,date) to authenticated;
