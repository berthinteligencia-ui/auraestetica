-- =====================================================================
-- 0011 · Regras da agenda (triggers e funções)
--
-- Camadas:
--   agenda_*           funções INTERNAS (recebem clinica_id). Só service_role executa;
--                      serão usadas pelo agente de IA e por jobs (Fases 4/5).
--   (sem prefixo)      funções PÚBLICAS para o painel: validam o papel do usuário logado
--                      e chamam as internas com a clínica dele.
--
-- Erros de negócio usam o código P0001 e mensagem em português (o app os exibe).
-- A trava final contra choque de horário são as exclusion constraints da 0010.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Triggers de agendamentos
-- ---------------------------------------------------------------------
create or replace function public.agendamentos_preparar()
returns trigger language plpgsql as $$
begin
  new.fim_ocupado := new.fim + make_interval(mins => new.intervalo_apos_min);
  return new;
end $$;

create trigger agendamentos_preparar_trg
  before insert or update on public.agendamentos
  for each row execute function public.agendamentos_preparar();

create or replace function public.agendamentos_transicao()
returns trigger language plpgsql as $$
declare
  v_ok boolean;
begin
  if tg_op = 'UPDATE' then
    -- Agendamento encerrado é imutável quanto a quem/quando/onde
    if old.status in ('concluido','faltou','cancelado')
       and (new.inicio <> old.inicio or new.fim <> old.fim or new.profissional_id <> old.profissional_id
            or new.cliente_id <> old.cliente_id or new.servico_id <> old.servico_id
            or new.sala_id is distinct from old.sala_id) then
      raise exception 'Agendamento % não pode mais ser alterado.', old.status;
    end if;

    if new.status <> old.status then
      v_ok := case old.status
          when 'pre_agendado'    then new.status in ('confirmado','cancelado','faltou')
          when 'confirmado'      then new.status in ('em_atendimento','faltou','cancelado')
          when 'em_atendimento'  then new.status in ('concluido','cancelado')
          else false end;
      if not v_ok then
        raise exception 'Transição de status inválida: % → %.', old.status, new.status;
      end if;
      case new.status
        when 'confirmado'     then new.confirmado_em := now(); new.expira_em := null;
        when 'em_atendimento' then new.iniciado_em := now();
        when 'concluido'      then new.concluido_em := now();
        when 'cancelado'      then new.cancelado_em := now(); new.expira_em := null;
        else null;
      end case;
    end if;
  end if;
  return new;
end $$;

create trigger agendamentos_transicao_trg
  before insert or update on public.agendamentos
  for each row execute function public.agendamentos_transicao();

-- ---------------------------------------------------------------------
-- Validação de um horário (usada por criar e remarcar)
-- ---------------------------------------------------------------------
create or replace function public.agenda_validar_horario(
  p_clinica uuid, p_profissional uuid, p_servico uuid, p_sala uuid,
  p_inicio timestamptz, p_fim timestamptz, p_ignorar_regras boolean
) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  cfg  public.config_agenda;
  tz   text;
begin
  select * into cfg from public.config_agenda where clinica_id = p_clinica;
  select fuso_horario into tz from public.clinicas where id = p_clinica;

  if not exists (select 1 from public.profissionais where id = p_profissional and clinica_id = p_clinica and ativo) then
    raise exception 'Profissional não encontrado ou inativo.';
  end if;
  if not exists (select 1 from public.servico_profissionais
                  where servico_id = p_servico and profissional_id = p_profissional and clinica_id = p_clinica) then
    raise exception 'Este profissional não atende o serviço escolhido.';
  end if;
  if p_sala is not null and not exists (select 1 from public.salas where id = p_sala and clinica_id = p_clinica and ativa) then
    raise exception 'Sala não encontrada ou inativa.';
  end if;

  if p_inicio < now() then
    raise exception 'Não é possível agendar no passado.';
  end if;

  if not p_ignorar_regras then
    if p_inicio < now() + make_interval(hours => cfg.antecedencia_min_horas) then
      raise exception 'Antecedência mínima de % hora(s) não respeitada.', cfg.antecedencia_min_horas;
    end if;
    if p_inicio > now() + make_interval(days => cfg.janela_max_dias) then
      raise exception 'Só é possível agendar até % dias à frente.', cfg.janela_max_dias;
    end if;
    -- precisa caber inteiro dentro de UM bloco do expediente (no fuso da clínica)
    if (p_inicio at time zone tz)::date <> (p_fim at time zone tz)::date
       or not exists (
         select 1 from public.horarios_trabalho h
          where h.profissional_id = p_profissional
            and h.dia_semana = extract(dow from (p_inicio at time zone tz))::int
            and (p_inicio at time zone tz)::time >= h.hora_inicio
            and (p_fim at time zone tz)::time <= h.hora_fim) then
      raise exception 'Horário fora do expediente do profissional.';
    end if;
  end if;

  -- Bloqueios valem sempre (inclusive em encaixe)
  if exists (
    select 1 from public.bloqueios b
     where b.clinica_id = p_clinica
       and ((b.profissional_id is null and b.sala_id is null)
            or b.profissional_id = p_profissional
            or (b.sala_id is not null and b.sala_id = p_sala))
       and tstzrange(b.inicio, b.fim, '[)') && tstzrange(p_inicio, p_fim, '[)')) then
    raise exception 'Horário bloqueado (folga, feriado ou bloqueio).';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Criar
-- ---------------------------------------------------------------------
create or replace function public.agenda_criar(
  p_clinica uuid, p_cliente uuid, p_servico uuid, p_profissional uuid, p_inicio timestamptz,
  p_sala uuid default null, p_origem text default 'painel', p_encaixe boolean default false,
  p_observacoes text default null, p_status text default null, p_criado_por uuid default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  s    public.servicos;
  cfg  public.config_agenda;
  v_fim timestamptz;
  v_status text;
  v_id uuid;
begin
  select * into s from public.servicos where id = p_servico and clinica_id = p_clinica and ativo;
  if not found then raise exception 'Serviço não encontrado ou inativo.'; end if;
  if not exists (select 1 from public.clientes where id = p_cliente and clinica_id = p_clinica and anonimizado_em is null) then
    raise exception 'Cliente não encontrado.';
  end if;
  select * into cfg from public.config_agenda where clinica_id = p_clinica;

  v_fim := p_inicio + make_interval(mins => s.duracao_min);
  perform public.agenda_validar_horario(p_clinica, p_profissional, p_servico, p_sala, p_inicio, v_fim, p_encaixe);

  v_status := coalesce(p_status, case when s.exige_sinal then 'pre_agendado' else 'confirmado' end);
  if v_status not in ('pre_agendado','confirmado') then
    raise exception 'Um agendamento novo só pode nascer pré-agendado ou confirmado.';
  end if;

  begin
    insert into public.agendamentos (
      clinica_id, cliente_id, profissional_id, servico_id, sala_id, inicio, fim, intervalo_apos_min,
      status, origem, encaixe, preco_centavos, observacoes, expira_em, criado_por, confirmado_em)
    values (
      p_clinica, p_cliente, p_profissional, p_servico, p_sala, p_inicio, v_fim, s.intervalo_apos_min,
      v_status, p_origem, p_encaixe, s.preco_centavos, p_observacoes,
      case when v_status = 'pre_agendado' and s.exige_sinal then now() + make_interval(hours => cfg.horas_expirar_sinal) end,
      p_criado_por,
      case when v_status = 'confirmado' then now() end)
    returning id into v_id;
  exception when exclusion_violation then
    raise exception 'Horário indisponível: já existe um agendamento neste período.';
  end;
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- Remarcar
-- ---------------------------------------------------------------------
create or replace function public.agenda_remarcar(
  p_clinica uuid, p_id uuid, p_novo_inicio timestamptz,
  p_profissional uuid default null, p_sala uuid default null, p_encaixe boolean default false
) returns void
language plpgsql security definer set search_path = public as $$
declare
  a    public.agendamentos;
  cfg  public.config_agenda;
  v_prof uuid;
  v_sala uuid;
  v_fim  timestamptz;
begin
  select * into a from public.agendamentos where id = p_id and clinica_id = p_clinica for update;
  if not found then raise exception 'Agendamento não encontrado.'; end if;
  if a.status not in ('pre_agendado','confirmado') then
    raise exception 'Só é possível remarcar agendamentos pré-agendados ou confirmados.';
  end if;
  select * into cfg from public.config_agenda where clinica_id = p_clinica;
  if not p_encaixe and a.remarcacoes >= cfg.limite_remarcacoes then
    raise exception 'Limite de % remarcação(ões) atingido.', cfg.limite_remarcacoes;
  end if;

  v_prof := coalesce(p_profissional, a.profissional_id);
  v_sala := coalesce(p_sala, a.sala_id);
  v_fim  := p_novo_inicio + (a.fim - a.inicio);
  perform public.agenda_validar_horario(p_clinica, v_prof, a.servico_id, v_sala, p_novo_inicio, v_fim, p_encaixe);

  begin
    update public.agendamentos
       set inicio = p_novo_inicio, fim = v_fim, profissional_id = v_prof, sala_id = v_sala,
           remarcacoes = remarcacoes + 1, encaixe = encaixe or p_encaixe
     where id = p_id;
  exception when exclusion_violation then
    raise exception 'Horário indisponível: já existe um agendamento neste período.';
  end;
end $$;

-- ---------------------------------------------------------------------
-- Cancelar / mudar status
-- ---------------------------------------------------------------------
create or replace function public.agenda_status(
  p_clinica uuid, p_id uuid, p_status text, p_motivo text default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_status not in ('confirmado','em_atendimento','concluido','faltou','cancelado') then
    raise exception 'Status inválido.';
  end if;
  update public.agendamentos
     set status = p_status,
         motivo_cancelamento = case when p_status = 'cancelado' then nullif(btrim(p_motivo), '') else motivo_cancelamento end
   where id = p_id and clinica_id = p_clinica;
  if not found then raise exception 'Agendamento não encontrado.'; end if;
end $$;

-- Libera pré-agendamentos cujo sinal não foi pago a tempo (job — Fases 4/5)
create or replace function public.agenda_liberar_expirados()
returns table (agendamento_id uuid, clinica_id uuid, cliente_id uuid)
language sql security definer set search_path = public as $$
  update public.agendamentos
     set status = 'cancelado', motivo_cancelamento = 'sinal_expirado'
   where status = 'pre_agendado' and expira_em is not null and expira_em < now()
  returning id, clinica_id, cliente_id
$$;

-- ---------------------------------------------------------------------
-- Horários disponíveis
-- ---------------------------------------------------------------------
create or replace function public.agenda_horarios(
  p_clinica uuid, p_servico uuid, p_profissional uuid, p_de date, p_ate date, p_limite integer default 100
) returns table (prof_id uuid, slot_inicio timestamptz, slot_fim timestamptz)
language sql stable security definer set search_path = public as $$
  with cfg as (select * from public.config_agenda where clinica_id = p_clinica),
  clin as (select fuso_horario as tz from public.clinicas where id = p_clinica),
  svc as (select duracao_min, intervalo_apos_min from public.servicos
           where id = p_servico and clinica_id = p_clinica and ativo),
  profs as (
    select p.id from public.profissionais p
      join public.servico_profissionais sp on sp.profissional_id = p.id and sp.servico_id = p_servico
     where p.clinica_id = p_clinica and p.ativo and (p_profissional is null or p.id = p_profissional)),
  dias as (
    select d::date as dia from generate_series(p_de, least(p_ate, p_de + 62), interval '1 day') d),
  blocos as (
    select pr.id as prof,
           ((dias.dia + h.hora_inicio) at time zone clin.tz) as b_ini,
           ((dias.dia + h.hora_fim)    at time zone clin.tz) as b_fim
      from dias
      join public.horarios_trabalho h on h.dia_semana = extract(dow from dias.dia)::int
      join profs pr on pr.id = h.profissional_id
      cross join clin),
  cands as (
    select b.prof, g as ini, g + make_interval(mins => svc.duracao_min) as fim
      from blocos b cross join svc cross join cfg,
      lateral generate_series(b.b_ini, b.b_fim - make_interval(mins => svc.duracao_min),
                              make_interval(mins => cfg.slot_min)) g)
  select c.prof, c.ini, c.fim
    from cands c cross join cfg cross join svc
   where c.ini >= now() + make_interval(hours => cfg.antecedencia_min_horas)
     and c.ini <= now() + make_interval(days => cfg.janela_max_dias)
     and not exists (
       select 1 from public.agendamentos a
        where a.profissional_id = c.prof and a.status not in ('cancelado','faltou')
          and tstzrange(a.inicio, a.fim_ocupado, '[)')
              && tstzrange(c.ini, c.fim + make_interval(mins => svc.intervalo_apos_min), '[)'))
     and not exists (
       select 1 from public.bloqueios b
        where b.clinica_id = p_clinica
          and ((b.profissional_id is null and b.sala_id is null) or b.profissional_id = c.prof)
          and tstzrange(b.inicio, b.fim, '[)') && tstzrange(c.ini, c.fim, '[)'))
   order by c.ini, c.prof
   limit least(p_limite, 500)
$$;

-- ---------------------------------------------------------------------
-- Funções PÚBLICAS do painel (papel do usuário logado)
-- ---------------------------------------------------------------------
create or replace function public.horarios_disponiveis(
  p_servico uuid, p_profissional uuid default null, p_de date default current_date,
  p_ate date default current_date + 7, p_limite integer default 100
) returns table (profissional_id uuid, inicio timestamptz, fim timestamptz)
language sql stable security definer set search_path = public as $$
  select prof_id, slot_inicio, slot_fim
    from public.agenda_horarios(public.auth_clinica_id(), p_servico, p_profissional, p_de, p_ate, p_limite)
   where public.auth_papel() is not null
$$;

create or replace function public.criar_agendamento(
  p_cliente uuid, p_servico uuid, p_profissional uuid, p_inicio timestamptz,
  p_sala uuid default null, p_encaixe boolean default false, p_observacoes text default null,
  p_status text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then
    raise exception 'Você não tem permissão para agendar.' using errcode = '42501';
  end if;
  return public.agenda_criar(public.auth_clinica_id(), p_cliente, p_servico, p_profissional, p_inicio,
                             p_sala, 'painel', p_encaixe, p_observacoes, p_status, auth.uid());
end $$;

create or replace function public.remarcar_agendamento(
  p_id uuid, p_novo_inicio timestamptz, p_profissional uuid default null,
  p_sala uuid default null, p_encaixe boolean default false
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.tem_papel('admin','atendente') then
    raise exception 'Você não tem permissão para remarcar.' using errcode = '42501';
  end if;
  perform public.agenda_remarcar(public.auth_clinica_id(), p_id, p_novo_inicio, p_profissional, p_sala, p_encaixe);
end $$;

create or replace function public.alterar_status_agendamento(
  p_id uuid, p_status text, p_motivo text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_prof uuid;
begin
  if public.tem_papel('admin','atendente') then
    null;
  elsif public.tem_papel('profissional') then
    -- profissional só mexe nos próprios atendimentos e só em etapas clínicas
    select profissional_id into v_prof from public.agendamentos
     where id = p_id and clinica_id = public.auth_clinica_id();
    if v_prof is null or v_prof <> public.meu_profissional_id() or p_status not in ('em_atendimento','concluido','faltou') then
      raise exception 'Você não tem permissão para alterar este agendamento.' using errcode = '42501';
    end if;
  else
    raise exception 'Você não tem permissão para alterar agendamentos.' using errcode = '42501';
  end if;
  perform public.agenda_status(public.auth_clinica_id(), p_id, p_status, p_motivo);
end $$;

-- Helper: profissional vinculado ao usuário logado
create or replace function public.meu_profissional_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.profissionais where usuario_id = auth.uid() and ativo
$$;

-- ---------------------------------------------------------------------
-- Privilégios de execução
-- ---------------------------------------------------------------------
revoke all on function
  public.agenda_validar_horario(uuid,uuid,uuid,uuid,timestamptz,timestamptz,boolean),
  public.agenda_criar(uuid,uuid,uuid,uuid,timestamptz,uuid,text,boolean,text,text,uuid),
  public.agenda_remarcar(uuid,uuid,timestamptz,uuid,uuid,boolean),
  public.agenda_status(uuid,uuid,text,text),
  public.agenda_liberar_expirados(),
  public.agenda_horarios(uuid,uuid,uuid,date,date,integer),
  public.horarios_disponiveis(uuid,uuid,date,date,integer),
  public.criar_agendamento(uuid,uuid,uuid,timestamptz,uuid,boolean,text,text),
  public.remarcar_agendamento(uuid,timestamptz,uuid,uuid,boolean),
  public.alterar_status_agendamento(uuid,text,text),
  public.meu_profissional_id()
  from public, anon, authenticated;

grant execute on function
  public.agenda_validar_horario(uuid,uuid,uuid,uuid,timestamptz,timestamptz,boolean),
  public.agenda_criar(uuid,uuid,uuid,uuid,timestamptz,uuid,text,boolean,text,text,uuid),
  public.agenda_remarcar(uuid,uuid,timestamptz,uuid,uuid,boolean),
  public.agenda_status(uuid,uuid,text,text),
  public.agenda_liberar_expirados(),
  public.agenda_horarios(uuid,uuid,uuid,date,date,integer)
  to service_role;

grant execute on function
  public.horarios_disponiveis(uuid,uuid,date,date,integer),
  public.criar_agendamento(uuid,uuid,uuid,timestamptz,uuid,boolean,text,text),
  public.remarcar_agendamento(uuid,timestamptz,uuid,uuid,boolean),
  public.alterar_status_agendamento(uuid,text,text),
  public.meu_profissional_id()
  to authenticated;
