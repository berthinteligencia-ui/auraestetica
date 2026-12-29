-- Atualiza um banco que já está na 0013 até a 0019.
-- Cole TUDO no SQL Editor do Supabase e rode uma vez. Se der erro, nada é aplicado.
begin;

-- ===== 0014_whatsapp_config.sql =====
-- =====================================================================
-- 0014 · Configuração do WhatsApp (uazapiGO)
-- =====================================================================
-- Uma linha por clínica. Guarda o token da instância CIFRADO (AES-256-GCM no app)
-- e o segredo da URL do webhook (hash para busca + valor cifrado para reexibir).
--
-- Esta tabela NÃO é acessível pelo navegador: RLS ligada, sem nenhuma política para
-- authenticated e sem grants. Só o servidor (service_role), depois de validar que o
-- usuário é admin, lê e escreve — sempre filtrando pela clínica do próprio perfil.
-- =====================================================================

create table public.whatsapp_config (
  clinica_id             uuid primary key references public.clinicas(id) on delete cascade,
  servidor_url           text not null,                       -- https://xxx.uazapi.com
  token_cifrado          text not null,                       -- token da instância (cifrado)
  webhook_segredo_hash   text unique,                         -- sha256 (hex) do segredo da URL
  webhook_segredo_cifrado text,
  webhook_url_base       text,                                -- URL pública do sistema (ex.: https://app.suaclinica.com.br)
  webhook_ativo          boolean not null default false,
  status                 text not null default 'desconectado'
                           check (status in ('desconectado','conectando','conectado','hibernado')),
  numero                 text,                                -- só dígitos (jid.user)
  nome_perfil            text,
  ultimo_evento_em       timestamptz,                         -- último webhook recebido
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (servidor_url ~ '^https://'),
  check ((webhook_segredo_hash is null) = (webhook_segredo_cifrado is null))
);

create trigger whatsapp_config_updated_at before update on public.whatsapp_config
  for each row execute function public.set_updated_at();

alter table public.whatsapp_config enable row level security;
revoke all on public.whatsapp_config from anon, authenticated;

-- ===== 0015_lembretes.sql =====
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

-- ===== 0016_crm.sql =====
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

-- ===== 0017_google_agenda.sql =====
-- =====================================================================
-- 0017 · Google Agenda (sincronização de agendamentos)
-- =====================================================================
-- - google_config: UMA conta Google por clínica; guarda só o refresh token CIFRADO (AES-256-GCM no app).
--   Sem acesso para o navegador (RLS ligada, sem policies, sem grants): só service_role.
-- - google_calendarios: qual agenda do Google corresponde a cada profissional + sync token (incremental).
-- - google_outbox: fila de envio ao Google. Chave = agendamento (uma linha por agendamento); o worker
--   lê o estado ATUAL do agendamento, então mudanças repetidas se fundem. O envio é idempotente
--   (id do evento = id do agendamento), logo pode ser tentado de novo sem duplicar.
-- - google_pendencias: o que a recepção precisa olhar (evento sem cliente, conflito, evento removido).
-- - bloqueios.google_event_id: eventos "de fora" bloqueiam o horário até alguém tratá-los.
-- =====================================================================

create table public.google_config (
  clinica_id             uuid primary key references public.clinicas(id) on delete cascade,
  refresh_token_cifrado  text not null,
  email_google           text,
  status                 text not null default 'conectado' check (status in ('conectado','erro_autorizacao')),
  erro                   text,
  conectado_por          uuid references public.usuarios(id),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create trigger google_config_updated_at before update on public.google_config
  for each row execute function public.set_updated_at();

create table public.google_calendarios (
  id                       uuid primary key default gen_random_uuid(),
  clinica_id               uuid not null references public.clinicas(id) on delete cascade,
  profissional_id          uuid not null,
  calendario_id            text not null check (length(calendario_id) between 1 and 300),
  calendario_nome          text,
  sync_token               text,
  page_token               text,                         -- retomada de uma sincronização grande interrompida entre páginas
  ultima_sincronizacao_em  timestamptz,
  ultimo_erro              text,
  ignorados                integer not null default 0,   -- eventos recorrentes/sem horário ignorados na última sincronização
  created_at               timestamptz not null default now(),
  unique (id, clinica_id),
  unique (profissional_id),
  unique (clinica_id, calendario_id),
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id) on delete cascade
);

alter table public.bloqueios add column google_event_id text;
create unique index bloqueios_google_uq on public.bloqueios (clinica_id, google_event_id) where google_event_id is not null;

create table public.google_outbox (
  agendamento_id   uuid primary key references public.agendamentos(id) on delete cascade,
  clinica_id       uuid not null references public.clinicas(id) on delete cascade,
  status           text not null default 'pendente' check (status in ('pendente','enviando','falhou')),
  tentativas       integer not null default 0,
  proxima_em       timestamptz not null default now(),
  reservado_em     timestamptz,
  remover_de       text,                 -- agenda antiga (profissional trocado): o evento sai de lá
  erro             text,
  created_at       timestamptz not null default now()
);
create index google_outbox_fila_idx on public.google_outbox (proxima_em) where status = 'pendente';

create table public.google_pendencias (
  id               uuid primary key default gen_random_uuid(),
  clinica_id       uuid not null references public.clinicas(id) on delete cascade,
  profissional_id  uuid,
  google_event_id  text not null,
  tipo             text not null check (tipo in ('sem_cliente','cliente_identificado','conflito_horario','excluido_no_google')),
  resumo           text,                 -- título do evento, truncado
  inicio           timestamptz,
  fim              timestamptz,
  cliente_id       uuid,
  agendamento_id   uuid,
  criada_em        timestamptz not null default now(),
  resolvida_em     timestamptz,
  resolvida_por    uuid references public.usuarios(id),
  foreign key (profissional_id, clinica_id) references public.profissionais(id, clinica_id) on delete cascade,
  foreign key (cliente_id, clinica_id) references public.clientes(id, clinica_id),
  foreign key (agendamento_id, clinica_id) references public.agendamentos(id, clinica_id) on delete cascade
);
create unique index google_pendencias_aberta_uq on public.google_pendencias (clinica_id, google_event_id, tipo) where resolvida_em is null;

-- ---------------------------------------------------------------------
-- Fila de saída: todo agendamento relevante de um profissional com agenda Google vira um item
-- ---------------------------------------------------------------------
create or replace function public.google_outbox_enfileirar()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_antigo text;
begin
  if tg_op = 'UPDATE' and old.profissional_id is distinct from new.profissional_id then
    select g.calendario_id into v_antigo from public.google_calendarios g where g.profissional_id = old.profissional_id;
  end if;
  if v_antigo is null and not exists (select 1 from public.google_calendarios g where g.profissional_id = new.profissional_id) then
    return new;
  end if;
  insert into public.google_outbox (agendamento_id, clinica_id, remover_de)
    values (new.id, new.clinica_id, v_antigo)
  on conflict (agendamento_id) do update
     set status = 'pendente', tentativas = 0, proxima_em = now(), reservado_em = null, erro = null,
         remover_de = coalesce(excluded.remover_de, public.google_outbox.remover_de);
  return new;
end $$;

-- Só colunas que mudam o evento: gravar google_event_id/google_etag NÃO realimenta a fila (sem laço).
create trigger agendamentos_google_trg
  after insert or update of inicio, fim, status, profissional_id, servico_id, sala_id, cliente_id on public.agendamentos
  for each row execute function public.google_outbox_enfileirar();

create or replace function public.google_enfileirar_futuros(p_clinica uuid, p_profissional uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  insert into public.google_outbox (agendamento_id, clinica_id)
    select a.id, a.clinica_id from public.agendamentos a
     where a.clinica_id = p_clinica and a.profissional_id = p_profissional
       and a.fim > now() - interval '1 day' and a.status not in ('cancelado')
  on conflict (agendamento_id) do update set status = 'pendente', tentativas = 0, proxima_em = now(), reservado_em = null, erro = null;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.google_outbox_reservar(p_limite integer default 20)
returns table (agendamento_id uuid, clinica_id uuid, tentativas integer, remover_de text)
language plpgsql security definer set search_path = public as $$
begin
  -- travado em 'enviando': pode voltar para a fila porque o envio é idempotente
  update public.google_outbox o set status = 'pendente', reservado_em = null
   where o.status = 'enviando' and o.reservado_em < now() - interval '10 minutes';
  return query
  with sel as (
    select o.agendamento_id from public.google_outbox o
     where o.status = 'pendente' and o.proxima_em <= now()
       and exists (select 1 from public.google_config c where c.clinica_id = o.clinica_id and c.status = 'conectado')
     order by o.proxima_em limit greatest(p_limite, 0)
       for update of o skip locked)
  update public.google_outbox o set status = 'enviando', reservado_em = now()
    from sel where o.agendamento_id = sel.agendamento_id
  returning o.agendamento_id, o.clinica_id, o.tentativas, o.remover_de;
end $$;

create or replace function public.google_outbox_concluir(p_agendamento uuid, p_ok boolean, p_erro text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_ok then
    -- se uma mudança nova chegou durante o envio, o item voltou a 'pendente' e fica na fila
    delete from public.google_outbox where agendamento_id = p_agendamento and status = 'enviando';
  else
    update public.google_outbox
       set tentativas = tentativas + 1,
           status = case when tentativas + 1 >= 5 then 'falhou' else 'pendente' end,
           proxima_em = now() + make_interval(mins => power(2, tentativas + 1)::integer),
           reservado_em = null, erro = left(p_erro, 300)
     where agendamento_id = p_agendamento and status = 'enviando';
  end if;
end $$;

-- Tudo o que o worker precisa para montar o evento (nome só o primeiro; sem telefone/e-mail/observações)
create or replace function public.google_dados_agendamento(p_agendamento uuid)
returns table (id uuid, clinica_id uuid, status text, inicio timestamptz, fim timestamptz, google_event_id text,
               servico text, cliente_primeiro_nome text, profissional text, sala text, fuso text, calendario_id text)
language sql stable security definer set search_path = public as $$
  select a.id, a.clinica_id, a.status, a.inicio, a.fim, a.google_event_id,
         s.nome, split_part(btrim(c.nome), ' ', 1), p.nome, sa.nome, cl.fuso_horario, g.calendario_id
    from public.agendamentos a
    join public.servicos s on s.id = a.servico_id
    join public.clientes c on c.id = a.cliente_id
    join public.profissionais p on p.id = a.profissional_id
    join public.clinicas cl on cl.id = a.clinica_id
    left join public.salas sa on sa.id = a.sala_id
    left join public.google_calendarios g on g.profissional_id = a.profissional_id
   where a.id = p_agendamento
$$;

create or replace function public.google_vincular_evento(p_agendamento uuid, p_event_id text, p_etag text)
returns void language sql security definer set search_path = public as $$
  update public.agendamentos set google_event_id = p_event_id, google_etag = p_etag where id = p_agendamento
$$;

-- ---------------------------------------------------------------------
-- Entrada (Google -> sistema)
-- ---------------------------------------------------------------------
create or replace function public.google_bloqueio_upsert(
  p_clinica uuid, p_profissional uuid, p_event_id text, p_inicio timestamptz, p_fim timestamptz, p_motivo text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if p_fim <= p_inicio then raise exception 'Intervalo inválido.'; end if;
  insert into public.bloqueios (clinica_id, profissional_id, inicio, fim, tipo, motivo, google_event_id)
    values (p_clinica, p_profissional, p_inicio, p_fim, 'bloqueio', left(p_motivo, 200), p_event_id)
  on conflict (clinica_id, google_event_id) where google_event_id is not null
  do update set inicio = excluded.inicio, fim = excluded.fim, motivo = excluded.motivo, profissional_id = excluded.profissional_id
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.google_bloqueio_remover(p_clinica uuid, p_event_id text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  delete from public.bloqueios where clinica_id = p_clinica and google_event_id = p_event_id;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Evento de fora que sumiu do Google: as pendências abertas dele (cliente/sem cliente) perdem o sentido
create or replace function public.google_pendencias_resolver_evento(p_clinica uuid, p_event_id text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.google_pendencias set resolvida_em = now()
   where clinica_id = p_clinica and google_event_id = p_event_id and resolvida_em is null
     and tipo in ('sem_cliente','cliente_identificado');
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Sem sincronização (desligar profissional, trocar de agenda, desconectar) os bloqueios vindos do
-- Google ficariam para sempre: remove-os (e as pendências deles). p_profissional null = a clínica toda.
create or replace function public.google_limpar_bloqueios(p_clinica uuid, p_profissional uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.google_pendencias set resolvida_em = now()
   where clinica_id = p_clinica and resolvida_em is null and tipo in ('sem_cliente','cliente_identificado')
     and (p_profissional is null or profissional_id = p_profissional);
  delete from public.bloqueios
   where clinica_id = p_clinica and google_event_id is not null
     and (p_profissional is null or profissional_id = p_profissional);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.google_pendencia_registrar(
  p_clinica uuid, p_profissional uuid, p_event_id text, p_tipo text, p_resumo text,
  p_inicio timestamptz, p_fim timestamptz, p_cliente uuid default null, p_agendamento uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into public.google_pendencias (clinica_id, profissional_id, google_event_id, tipo, resumo, inicio, fim, cliente_id, agendamento_id)
    values (p_clinica, p_profissional, p_event_id, p_tipo, left(p_resumo, 120), p_inicio, p_fim, p_cliente, p_agendamento)
  on conflict (clinica_id, google_event_id, tipo) where resolvida_em is null
  do update set resumo = excluded.resumo, inicio = excluded.inicio, fim = excluded.fim,
                cliente_id = excluded.cliente_id, agendamento_id = excluded.agendamento_id
  returning id into v_id;
  return v_id;
end $$;

-- Cliente identificado por telefone/e-mail: só devolve se for EXATAMENTE um (ambiguidade = ninguém)
create or replace function public.google_achar_cliente(p_clinica uuid, p_telefones text[], p_emails text[])
returns uuid language sql stable security definer set search_path = public as $$
  select case when count(distinct c.id) = 1 then (array_agg(distinct c.id))[1] end
    from public.clientes c
   where c.clinica_id = p_clinica and c.anonimizado_em is null
     and (c.telefone_e164 = any (coalesce(p_telefones, '{}'))
          or (c.email is not null and c.email::text = any (coalesce(p_emails, '{}'))))
$$;

-- ---------------------------------------------------------------------
-- Painel: resolver pendência (admin/atendente)
-- ---------------------------------------------------------------------
create or replace function public.resolver_pendencia_google(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then raise exception 'Sem permissão.'; end if;
  update public.google_pendencias set resolvida_em = now(), resolvida_por = auth.uid()
   where id = p_id and clinica_id = public.auth_clinica_id() and resolvida_em is null;
  if not found then raise exception 'Pendência não encontrada.'; end if;
end $$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.google_config enable row level security;
alter table public.google_calendarios enable row level security;
alter table public.google_outbox enable row level security;
alter table public.google_pendencias enable row level security;
revoke all on public.google_config, public.google_outbox from anon, authenticated;
revoke all on public.google_calendarios, public.google_pendencias from anon;
revoke insert, update, delete, truncate on public.google_calendarios, public.google_pendencias from authenticated;

create policy google_calendarios_ler on public.google_calendarios for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
create policy google_pendencias_ler on public.google_pendencias for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

revoke execute on function
  public.google_outbox_enfileirar(), public.google_enfileirar_futuros(uuid,uuid), public.google_outbox_reservar(integer),
  public.google_outbox_concluir(uuid,boolean,text), public.google_dados_agendamento(uuid), public.google_vincular_evento(uuid,text,text),
  public.google_bloqueio_upsert(uuid,uuid,text,timestamptz,timestamptz,text), public.google_bloqueio_remover(uuid,text),
  public.google_pendencia_registrar(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid,uuid), public.google_achar_cliente(uuid,text[],text[]),
  public.google_pendencias_resolver_evento(uuid,text), public.google_limpar_bloqueios(uuid,uuid),
  public.resolver_pendencia_google(uuid)
  from public, anon, authenticated;
grant execute on function
  public.google_enfileirar_futuros(uuid,uuid), public.google_outbox_reservar(integer),
  public.google_outbox_concluir(uuid,boolean,text), public.google_dados_agendamento(uuid), public.google_vincular_evento(uuid,text,text),
  public.google_bloqueio_upsert(uuid,uuid,text,timestamptz,timestamptz,text), public.google_bloqueio_remover(uuid,text),
  public.google_pendencia_registrar(uuid,uuid,text,text,text,timestamptz,timestamptz,uuid,uuid), public.google_achar_cliente(uuid,text[],text[]),
  public.google_pendencias_resolver_evento(uuid,text), public.google_limpar_bloqueios(uuid,uuid)
  to service_role;
grant execute on function public.resolver_pendencia_google(uuid) to authenticated;

-- ===== 0018_whatsapp_direto.sql =====
-- =====================================================================
-- 0018 · WhatsApp conectado DIRETO ao sistema (sem API de terceiros)
-- =====================================================================
-- O próprio servidor se conecta como "aparelho conectado" (WhatsApp Web, multi-dispositivo).
-- Saem o endereço/token da uazapi e o webhook; entra a sessão do aparelho, cifrada pelo app.
-- As duas tabelas continuam invisíveis para o navegador (RLS sem políticas, sem grants).
-- =====================================================================

alter table public.whatsapp_config
  drop column servidor_url,
  drop column token_cifrado,
  drop column webhook_segredo_hash,
  drop column webhook_segredo_cifrado,
  drop column webhook_url_base,
  drop column webhook_ativo;
alter table public.whatsapp_config
  add column pareado boolean not null default false;   -- há sessão válida: reconectar quando o servidor iniciar
update public.whatsapp_config set status = 'desconectado', numero = null, nome_perfil = null;

-- Credenciais e chaves de criptografia do aparelho (quem tem isto lê e envia como a clínica!)
create table public.whatsapp_sessao (
  clinica_id    uuid not null references public.clinicas(id) on delete cascade,
  chave         text not null,                          -- 'creds' ou '<tipo>:<id>'
  valor_cifrado text not null,                          -- AES-256-GCM (aplicação)
  updated_at    timestamptz not null default now(),
  primary key (clinica_id, chave)
);
create trigger whatsapp_sessao_updated_at before update on public.whatsapp_sessao
  for each row execute function public.set_updated_at();
alter table public.whatsapp_sessao enable row level security;
revoke all on public.whatsapp_sessao from anon, authenticated;

-- ---------------------------------------------------------------------
-- Lembretes e campanhas só saem da fila com o WhatsApp CONECTADO. Antes bastava haver
-- configuração: com o aparelho fora do ar, cada envio viraria "falhou" sem chance de sair depois.
-- ---------------------------------------------------------------------
do $$
declare
  f record;
  v_novo text;
begin
  for f in select * from (values
      ('public.lembretes_reservar(integer)', 'w.clinica_id = l.clinica_id)', 'w.clinica_id = l.clinica_id and w.status = ''conectado'')'),
      ('public.campanhas_reservar(integer)', 'w.clinica_id = d.clinica_id)', 'w.clinica_id = d.clinica_id and w.status = ''conectado'')')
    ) as t(assinatura, de, para)
  loop
    v_novo := replace(pg_get_functiondef(f.assinatura::regprocedure), f.de, f.para);
    if position(f.para in v_novo) = 0 then raise exception 'Trecho esperado não encontrado em %', f.assinatura; end if;
    execute v_novo;
  end loop;
end $$;

-- ===== 0019_conversas_agente.sql =====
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

notify pgrst, 'reload schema';
commit;
