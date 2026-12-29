-- Atualização 0030 e 0031 (equipe de marketing, Instagram e carrossel). Rode tudo de uma vez. Se já rodou a 0030, ou as duas, rode de novo: não tem problema.
begin;
-- =====================================================================
-- 0030 · Equipe de marketing (agentes de IA) e publicação no Instagram
-- =====================================================================
--   * Os agentes só preparam: publicar exige aprovação de um administrador (CHECK na tabela).
--   * Mudar texto ou mídia depois de aprovado cancela a aprovação (trigger).
--   * O texto publicado é o que foi aprovado (texto_final), com a identificação do profissional.
--   * Publicação NO MÁXIMO UMA VEZ: publish_enviado_em é gravado antes do pedido e nunca há reenvio às cegas.
--   * Gasto com imagem e vídeo tem teto mensal, conferido com trava antes de cada geração.
--   * Nenhum dado de cliente entra aqui.
-- =====================================================================

create table if not exists public.marketing_config (
  clinica_id           uuid primary key references public.clinicas(id) on delete cascade,
  automatico           boolean not null default false,      -- monta a semana sozinha (a aprovação continua humana)
  publico              text not null default '' check (length(publico) <= 1000),
  tom                  text not null default '' check (length(tom) <= 500),
  objetivos            text not null default '' check (length(objetivos) <= 1000),
  evitar               text not null default '' check (length(evitar) <= 1000),
  assinatura           text not null check (length(btrim(assinatura)) between 5 and 200),
  posts_semana         integer not null default 3 check (posts_semana between 1 and 7),
  gerar_midia          boolean not null default true,
  limite_mensal_usd    numeric(8,2) not null default 10 check (limite_mensal_usd between 0 and 1000),
  updated_at           timestamptz not null default now()
);
drop trigger if exists marketing_config_updated_at on public.marketing_config;
create trigger marketing_config_updated_at before update on public.marketing_config
  for each row execute function public.set_updated_at();

-- Acesso ao Instagram: cifrado pelo app e invisível para o navegador (RLS sem políticas)
create table if not exists public.marketing_instagram (
  clinica_id     uuid primary key references public.clinicas(id) on delete cascade,
  ig_user_id     text not null check (ig_user_id ~ '^[0-9]{1,30}$'),
  usuario        text not null,
  token_cifrado  text not null,
  expira_em      timestamptz not null,
  renovado_em    timestamptz not null default now(),
  erro           text
);

create table if not exists public.marketing_posts (
  id                  uuid primary key default gen_random_uuid(),
  clinica_id          uuid not null references public.clinicas(id) on delete cascade,
  status              text not null default 'redacao'
                      check (status in ('redacao','midia','revisao','aprovacao','agendado','publicando','publicado','falhou','descartado')),
  formato             text not null check (formato in ('imagem','reel')),
  tema                text not null check (length(btrim(tema)) between 3 and 300),
  objetivo            text not null default '' check (length(objetivo) <= 200),
  angulo              text not null default '' check (length(angulo) <= 600),
  instrucao           text check (length(instrucao) <= 1500),   -- pedido de ajuste (da pessoa ou do revisor)
  legenda             text not null default '' check (length(legenda) <= 2200),
  hashtags            text[] not null default '{}' check (cardinality(hashtags) <= 30),
  texto_alt           text not null default '' check (length(texto_alt) <= 1000),
  midia_propria       boolean not null default false,
  midia_caminho       text,
  midia_mime          text check (midia_mime in ('image/jpeg','video/mp4','video/quicktime')),
  midia_ia            boolean not null default false,
  parecer             jsonb,
  refacoes            integer not null default 0,
  versao              integer not null default 1,
  publicar_em         timestamptz,
  aprovado_por        uuid references public.usuarios(id) on delete set null,
  aprovado_em         timestamptz,
  texto_final         text check (length(texto_final) <= 2200),
  container_id        text,
  publicando_desde    timestamptz,
  publish_enviado_em  timestamptz,
  ig_media_id         text,
  permalink           text,
  publicado_em        timestamptz,
  metricas            jsonb,
  metricas_em         timestamptz,
  erro                text,
  tentativas          integer not null default 0,
  reserva             uuid,
  reservado_ate       timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint marketing_so_publica_aprovado check (
    status not in ('agendado','publicando','publicado')
    or (aprovado_em is not null and texto_final is not null and midia_caminho is not null and publicar_em is not null))
);
create index if not exists marketing_posts_clinica_idx on public.marketing_posts (clinica_id, created_at desc);
create index if not exists marketing_posts_fila_idx on public.marketing_posts (status, reservado_ate);
drop trigger if exists marketing_posts_updated_at on public.marketing_posts;
create trigger marketing_posts_updated_at before update on public.marketing_posts
  for each row execute function public.set_updated_at();

create or replace function public.marketing_posts_conteudo()
returns trigger language plpgsql set search_path = public as $$
begin
  if (new.legenda, new.hashtags, new.texto_alt, new.midia_caminho, new.formato)
     is distinct from (old.legenda, old.hashtags, old.texto_alt, old.midia_caminho, old.formato) then
    if old.status in ('publicando','publicado') then
      raise exception 'Este post já foi para o Instagram e não pode mais ser alterado.';
    end if;
    new.versao := old.versao + 1;
    new.aprovado_por := null; new.aprovado_em := null; new.texto_final := null;
    if new.status = 'agendado' then new.status := 'aprovacao'; end if;
  end if;
  return new;
end $$;
drop trigger if exists marketing_posts_conteudo_trg on public.marketing_posts;
create trigger marketing_posts_conteudo_trg before update on public.marketing_posts
  for each row execute function public.marketing_posts_conteudo();

-- Trabalhos sem post: montar a semana e analisar resultados
create table if not exists public.marketing_pedidos (
  id             uuid primary key default gen_random_uuid(),
  clinica_id     uuid not null references public.clinicas(id) on delete cascade,
  tipo           text not null check (tipo in ('plano','analise')),
  tema           text not null default '' check (length(tema) <= 500),
  quantidade     integer not null default 3 check (quantidade between 1 and 7),
  status         text not null default 'pendente' check (status in ('pendente','feito','falhou')),
  resultado      jsonb,
  erro           text,
  tentativas     integer not null default 0,
  reserva        uuid,
  reservado_ate  timestamptz,
  created_at     timestamptz not null default now()
);
-- clique duplo não gera trabalho (nem gasto) em dobro
create unique index if not exists marketing_pedidos_um_por_vez on public.marketing_pedidos (clinica_id, tipo) where status = 'pendente';

create table if not exists public.marketing_atividades (
  id          bigint generated always as identity primary key,
  clinica_id  uuid not null references public.clinicas(id) on delete cascade,
  post_id     uuid references public.marketing_posts(id) on delete set null,
  agente      text not null check (agente in ('estrategista','redator','diretor','revisor','publicador','analista')),
  texto       text not null check (length(texto) <= 500),
  ok          boolean not null default true,
  custo_usd   numeric(8,4) not null default 0 check (custo_usd >= 0),
  created_at  timestamptz not null default now()
);
create index if not exists marketing_atividades_idx on public.marketing_atividades (clinica_id, created_at desc);

-- ---------------------------------------------------------------------
-- Painel (administrador)
-- ---------------------------------------------------------------------
create or replace function public.marketing_exigir_admin()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.auth_clinica_id();
begin
  if v is null or not public.tem_papel('admin') then raise exception 'Você não tem permissão para esta ação.' using errcode = '42501'; end if;
  return v;
end $$;

create or replace function public.marketing_pedir(p_tipo text, p_tema text default '', p_quantidade integer default 3)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin(); v_id uuid;
begin
  if not exists (select 1 from public.marketing_config where clinica_id = v_clinica) then
    raise exception 'Preencha primeiro as informações da equipe em Configurar.';
  end if;
  insert into public.marketing_pedidos (clinica_id, tipo, tema, quantidade)
    values (v_clinica, p_tipo, coalesce(btrim(p_tema), ''), coalesce(p_quantidade, 3))
    on conflict (clinica_id, tipo) where status = 'pendente' do nothing returning id into v_id;
  if v_id is null then raise exception 'A equipe já está fazendo isso. Aguarde terminar.'; end if;
  return v_id;
end $$;

create or replace function public.marketing_criar_post(p_tema text, p_formato text, p_instrucao text, p_midia_propria boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin(); v_id uuid;
begin
  if not exists (select 1 from public.marketing_config where clinica_id = v_clinica) then
    raise exception 'Preencha primeiro as informações da equipe em Configurar.';
  end if;
  insert into public.marketing_posts (clinica_id, tema, formato, instrucao, midia_propria)
    values (v_clinica, btrim(p_tema), p_formato, nullif(btrim(p_instrucao), ''), coalesce(p_midia_propria, false)) returning id into v_id;
  return v_id;
end $$;

create or replace function public.marketing_editar(p_id uuid, p_legenda text, p_hashtags text[], p_texto_alt text)
returns void language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin();
begin
  update public.marketing_posts
     set legenda = btrim(p_legenda), hashtags = p_hashtags, texto_alt = btrim(p_texto_alt), reserva = null, reservado_ate = null,
         status = case when status = 'falhou' then 'aprovacao' else status end
   where id = p_id and clinica_id = v_clinica and status in ('aprovacao','agendado','falhou');
  if not found then raise exception 'Este post não pode ser editado agora.'; end if;
end $$;

-- p_versao: aprova exatamente o que estava na tela
create or replace function public.marketing_aprovar(p_id uuid, p_versao integer, p_publicar_em timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid := public.marketing_exigir_admin();
  p public.marketing_posts;
  v_texto text;
begin
  select * into p from public.marketing_posts where id = p_id and clinica_id = v_clinica for update;
  if p.id is null or p.status not in ('aprovacao','agendado','falhou') then raise exception 'Este post não pode ser aprovado agora.'; end if;
  if p.versao <> p_versao then raise exception 'O post mudou depois que você abriu a página. Confira de novo antes de aprovar.'; end if;
  if p.midia_caminho is null then raise exception 'Envie a foto ou o vídeo antes de aprovar.'; end if;
  if btrim(p.legenda) = '' then raise exception 'Escreva a legenda antes de aprovar.'; end if;
  if p_publicar_em < now() - interval '5 minutes' then raise exception 'Escolha uma data no futuro.'; end if;
  if p_publicar_em > now() + interval '90 days' then raise exception 'Escolha uma data nos próximos 90 dias.'; end if;
  select btrim(p.legenda) || E'\n\n' || btrim(c.assinatura)
         || case when cardinality(p.hashtags) > 0 then E'\n\n' || array_to_string(p.hashtags, ' ') else '' end
    into v_texto from public.marketing_config c where c.clinica_id = v_clinica;
  if length(v_texto) > 2200 then raise exception 'O texto passou de 2.200 caracteres, o limite do Instagram. Encurte a legenda.'; end if;
  update public.marketing_posts
     set status = 'agendado', aprovado_por = auth.uid(), aprovado_em = now(), texto_final = v_texto,
         publicar_em = coalesce(p_publicar_em, now()), erro = null, tentativas = 0, reserva = null, reservado_ate = null,
         container_id = null, publicando_desde = null, publish_enviado_em = null
   where id = p_id;
end $$;

create or replace function public.marketing_refazer(p_id uuid, p_instrucao text, p_nova_midia boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin();
begin
  update public.marketing_posts
     set status = 'redacao', instrucao = nullif(btrim(p_instrucao), ''), refacoes = 0, tentativas = 0, erro = null, parecer = null,
         reserva = null, reservado_ate = null, aprovado_em = null, aprovado_por = null, texto_final = null,
         midia_caminho = case when p_nova_midia then null else midia_caminho end,
         midia_propria = midia_propria and not coalesce(p_nova_midia, false)
   where id = p_id and clinica_id = v_clinica and status in ('aprovacao','agendado','falhou');
  if not found then raise exception 'Este post não pode ser refeito agora.'; end if;
end $$;

create or replace function public.marketing_descartar(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin();
begin
  update public.marketing_posts set status = 'descartado', reserva = null, reservado_ate = null
   where id = p_id and clinica_id = v_clinica and status not in ('publicando','publicado','descartado');
  if not found then raise exception 'Este post não pode ser descartado agora.'; end if;
end $$;

-- ---------------------------------------------------------------------
-- Rotina (service_role)
-- ---------------------------------------------------------------------
-- Entrega UM trabalho por vez. A reserva vence sozinha se o servidor cair no meio.
create or replace function public.marketing_reservar()
returns table (tipo text, id uuid, clinica uuid, reserva uuid)
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_clinica uuid; v_tipo text; v_reserva uuid := gen_random_uuid();
begin
  update public.marketing_posts p set status = 'falhou', erro = 'O sistema ficou desligado na hora marcada. Escolha outra data.'
   where p.status = 'agendado' and p.publicar_em < now() - interval '24 hours';
  -- caiu várias vezes no mesmo passo: para de insistir (e de gastar)
  update public.marketing_posts p set status = 'falhou', erro = coalesce(p.erro, 'O trabalho foi interrompido várias vezes.')
   where p.status in ('redacao','midia','revisao') and p.tentativas >= 3 and coalesce(p.reservado_ate, '-infinity') < now();
  update public.marketing_pedidos d set status = 'falhou', erro = coalesce(d.erro, 'O trabalho foi interrompido várias vezes.')
   where d.status = 'pendente' and d.tentativas >= 3 and coalesce(d.reservado_ate, '-infinity') < now();

  select p.id, p.clinica_id, p.status into v_id, v_clinica, v_tipo from public.marketing_posts p
   where (p.status in ('redacao','midia','revisao','publicando') or (p.status = 'agendado' and p.publicar_em <= now()))
     and coalesce(p.reservado_ate, '-infinity') < now()
   order by (p.status in ('agendado','publicando')) desc, p.updated_at limit 1 for update skip locked;
  if v_id is not null then
    update public.marketing_posts p set reserva = v_reserva, reservado_ate = now() + interval '10 minutes', tentativas = p.tentativas + 1 where p.id = v_id;
    return query select v_tipo, v_id, v_clinica, v_reserva;
    return;
  end if;

  -- a análise vem antes do plano, que usa as conclusões dela
  select d.id, d.clinica_id, d.tipo into v_id, v_clinica, v_tipo from public.marketing_pedidos d
   where d.status = 'pendente' and coalesce(d.reservado_ate, '-infinity') < now()
     and (d.tipo = 'analise' or not exists (select 1 from public.marketing_pedidos a where a.clinica_id = d.clinica_id and a.tipo = 'analise' and a.status = 'pendente'))
   order by d.created_at limit 1 for update skip locked;
  if v_id is null then return; end if;
  update public.marketing_pedidos d set reserva = v_reserva, reservado_ate = now() + interval '10 minutes', tentativas = d.tentativas + 1 where d.id = v_id;
  return query select v_tipo, v_id, v_clinica, v_reserva;
end $$;

-- Modo automático: uma semana de posts a cada 7 dias, se a fila de aprovação não estiver acumulada
create or replace function public.marketing_semana()
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  create temp table if not exists _mkt_semana (clinica_id uuid, posts integer) on commit drop;
  truncate _mkt_semana;
  insert into _mkt_semana select c.clinica_id, c.posts_semana from public.marketing_config c
   where c.automatico
     and not exists (select 1 from public.marketing_pedidos d where d.clinica_id = c.clinica_id and d.tipo = 'plano' and d.created_at > now() - interval '7 days')
     and (select count(*) from public.marketing_posts p where p.clinica_id = c.clinica_id and p.status = 'aprovacao') < 10;
  insert into public.marketing_pedidos (clinica_id, tipo)
    select s.clinica_id, 'analise' from _mkt_semana s
     where exists (select 1 from public.marketing_posts p where p.clinica_id = s.clinica_id and p.status = 'publicado' and p.metricas is not null)
    on conflict (clinica_id, tipo) where status = 'pendente' do nothing;
  insert into public.marketing_pedidos (clinica_id, tipo, quantidade) select s.clinica_id, 'plano', s.posts from _mkt_semana s
    on conflict (clinica_id, tipo) where status = 'pendente' do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.marketing_gasto_mes(p_clinica uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(a.custo_usd), 0) from public.marketing_atividades a
    join public.clinicas c on c.id = a.clinica_id
   where a.clinica_id = p_clinica and a.created_at >= date_trunc('month', now() at time zone c.fuso_horario) at time zone c.fuso_horario
$$;

-- Anota o gasto ANTES de gerar e devolve o número da anotação. null = passaria do teto do mês.
create or replace function public.marketing_gastar(p_clinica uuid, p_post uuid, p_valor numeric, p_texto text)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_teto numeric; v_id bigint;
begin
  select limite_mensal_usd into v_teto from public.marketing_config where clinica_id = p_clinica for update;
  if v_teto is null or public.marketing_gasto_mes(p_clinica) + p_valor > v_teto then return null; end if;
  insert into public.marketing_atividades (clinica_id, post_id, agente, texto, custo_usd) values (p_clinica, p_post, 'diretor', p_texto, p_valor) returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.marketing_config enable row level security;
alter table public.marketing_instagram enable row level security;
alter table public.marketing_posts enable row level security;
alter table public.marketing_pedidos enable row level security;
alter table public.marketing_atividades enable row level security;
revoke all on public.marketing_config, public.marketing_instagram, public.marketing_posts, public.marketing_pedidos, public.marketing_atividades from anon, authenticated;
grant select, insert, update on public.marketing_config to authenticated;
grant select on public.marketing_posts, public.marketing_pedidos, public.marketing_atividades to authenticated;
grant all on public.marketing_config, public.marketing_instagram, public.marketing_posts, public.marketing_pedidos, public.marketing_atividades to service_role;

drop policy if exists marketing_config_ler on public.marketing_config;
create policy marketing_config_ler on public.marketing_config for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
drop policy if exists marketing_config_criar on public.marketing_config;
create policy marketing_config_criar on public.marketing_config for insert to authenticated
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));
drop policy if exists marketing_config_editar on public.marketing_config;
create policy marketing_config_editar on public.marketing_config for update to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'))
  with check (clinica_id = public.auth_clinica_id() and public.tem_papel('admin'));
drop policy if exists marketing_posts_ler on public.marketing_posts;
create policy marketing_posts_ler on public.marketing_posts for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
drop policy if exists marketing_pedidos_ler on public.marketing_pedidos;
create policy marketing_pedidos_ler on public.marketing_pedidos for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));
drop policy if exists marketing_atividades_ler on public.marketing_atividades;
create policy marketing_atividades_ler on public.marketing_atividades for select to authenticated
  using (clinica_id = public.auth_clinica_id() and public.tem_papel('admin','atendente'));

revoke execute on function
  public.marketing_exigir_admin(), public.marketing_posts_conteudo(), public.marketing_reservar(), public.marketing_semana(),
  public.marketing_gasto_mes(uuid), public.marketing_gastar(uuid,uuid,numeric,text)
  from public, anon, authenticated;
grant execute on function
  public.marketing_reservar(), public.marketing_semana(), public.marketing_gasto_mes(uuid), public.marketing_gastar(uuid,uuid,numeric,text)
  to service_role;
revoke execute on function
  public.marketing_pedir(text,text,integer), public.marketing_criar_post(text,text,text,boolean), public.marketing_editar(uuid,text,text[],text),
  public.marketing_aprovar(uuid,integer,timestamptz), public.marketing_refazer(uuid,text,boolean), public.marketing_descartar(uuid)
  from public, anon;
grant execute on function
  public.marketing_pedir(text,text,integer), public.marketing_criar_post(text,text,text,boolean), public.marketing_editar(uuid,text,text[],text),
  public.marketing_aprovar(uuid,integer,timestamptz), public.marketing_refazer(uuid,text,boolean), public.marketing_descartar(uuid)
  to authenticated;
notify pgrst, 'reload schema';

-- =====================================================================
-- 0031 · Equipe de marketing sem Instagram conectado e posts em carrossel
-- =====================================================================
--   * Pedir e criar posts não exige mais a configuração preenchida (teto de US$ 10 por mês até lá).
--   * Aprovar continua exigindo a identificação do profissional.
--   * Carrossel: páginas em "slides" (texto e arquivo); a primeira também fica em midia_caminho.
--   * "Já publiquei": a pessoa publicou pelo aplicativo do Instagram.
-- =====================================================================
alter table public.marketing_posts add column if not exists slides jsonb not null default '[]'::jsonb;
alter table public.marketing_posts add column if not exists foto_capa text;
alter table public.marketing_posts drop constraint if exists marketing_posts_formato_check;
alter table public.marketing_posts add constraint marketing_posts_formato_check check (formato in ('imagem','reel','carrossel'));
alter table public.marketing_posts drop constraint if exists marketing_posts_slides_check;
alter table public.marketing_posts add constraint marketing_posts_slides_check check (jsonb_typeof(slides) = 'array' and jsonb_array_length(slides) <= 10);

create or replace function public.marketing_posts_conteudo()
returns trigger language plpgsql set search_path = public as $$
begin
  if (new.legenda, new.hashtags, new.texto_alt, new.midia_caminho, new.formato, new.slides)
     is distinct from (old.legenda, old.hashtags, old.texto_alt, old.midia_caminho, old.formato, old.slides) then
    if old.status in ('publicando','publicado') then
      raise exception 'Este post já foi para o Instagram e não pode mais ser alterado.';
    end if;
    new.versao := old.versao + 1;
    new.aprovado_por := null; new.aprovado_em := null; new.texto_final := null;
    if new.status = 'agendado' then new.status := 'aprovacao'; end if;
  end if;
  return new;
end $$;

create or replace function public.marketing_pedir(p_tipo text, p_tema text default '', p_quantidade integer default 3)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin(); v_id uuid;
begin
  insert into public.marketing_pedidos (clinica_id, tipo, tema, quantidade)
    values (v_clinica, p_tipo, coalesce(btrim(p_tema), ''), coalesce(p_quantidade, 3))
    on conflict (clinica_id, tipo) where status = 'pendente' do nothing returning id into v_id;
  if v_id is null then raise exception 'A equipe já está fazendo isso. Aguarde terminar.'; end if;
  return v_id;
end $$;

create or replace function public.marketing_criar_post(p_tema text, p_formato text, p_instrucao text, p_midia_propria boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin(); v_id uuid;
begin
  insert into public.marketing_posts (clinica_id, tema, formato, instrucao, midia_propria)
    values (v_clinica, btrim(p_tema), p_formato, nullif(btrim(p_instrucao), ''), coalesce(p_midia_propria, false)) returning id into v_id;
  return v_id;
end $$;

-- p_versao: aprova exatamente o que estava na tela
create or replace function public.marketing_aprovar(p_id uuid, p_versao integer, p_publicar_em timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid := public.marketing_exigir_admin();
  p public.marketing_posts;
  v_texto text;
begin
  select * into p from public.marketing_posts where id = p_id and clinica_id = v_clinica for update;
  if p.id is null or p.status not in ('aprovacao','agendado','falhou') then raise exception 'Este post não pode ser aprovado agora.'; end if;
  if p.versao <> p_versao then raise exception 'O post mudou depois que você abriu a página. Confira de novo antes de aprovar.'; end if;
  if p.midia_caminho is null then raise exception 'Envie a foto ou o vídeo antes de aprovar.'; end if;
  if p.formato = 'carrossel' and (jsonb_array_length(p.slides) < 2 or exists (select 1 from jsonb_array_elements(p.slides) s where coalesce(s->>'caminho', '') = '')) then
    raise exception 'As páginas do carrossel ainda não estão prontas. Peça para a equipe refazer.';
  end if;
  if btrim(p.legenda) = '' then raise exception 'Escreva a legenda antes de aprovar.'; end if;
  if p_publicar_em < now() - interval '5 minutes' then raise exception 'Escolha uma data no futuro.'; end if;
  if p_publicar_em > now() + interval '90 days' then raise exception 'Escolha uma data nos próximos 90 dias.'; end if;
  select btrim(p.legenda) || E'\n\n' || btrim(c.assinatura)
         || case when cardinality(p.hashtags) > 0 then E'\n\n' || array_to_string(p.hashtags, ' ') else '' end
    into v_texto from public.marketing_config c where c.clinica_id = v_clinica;
  if v_texto is null then raise exception 'Preencha a identificação do profissional em Configurar equipe. Ela é obrigatória na publicidade em saúde.'; end if;
  if length(v_texto) > 2200 then raise exception 'O texto passou de 2.200 caracteres, o limite do Instagram. Encurte a legenda.'; end if;
  update public.marketing_posts
     set status = 'agendado', aprovado_por = auth.uid(), aprovado_em = now(), texto_final = v_texto,
         publicar_em = coalesce(p_publicar_em, now()), erro = null, tentativas = 0, reserva = null, reservado_ate = null,
         container_id = null, publicando_desde = null, publish_enviado_em = null
   where id = p_id;
end $$;

-- A pessoa publicou pelo aplicativo: vale como aprovação e tira o post da fila, sem nenhum envio
create or replace function public.marketing_publiquei(p_id uuid, p_versao integer)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.marketing_aprovar(p_id, p_versao, null);
  update public.marketing_posts set status = 'publicado', publicado_em = now() where id = p_id;
end $$;

create or replace function public.marketing_refazer(p_id uuid, p_instrucao text, p_nova_midia boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_clinica uuid := public.marketing_exigir_admin();
begin
  update public.marketing_posts
     set status = 'redacao', instrucao = nullif(btrim(p_instrucao), ''), refacoes = 0, tentativas = 0, erro = null, parecer = null,
         reserva = null, reservado_ate = null, aprovado_em = null, aprovado_por = null, texto_final = null,
         midia_caminho = case when p_nova_midia then null else midia_caminho end,
         foto_capa = case when p_nova_midia then null else foto_capa end,
         slides = case when p_nova_midia then '[]'::jsonb else slides end,
         midia_ia = midia_ia and not coalesce(p_nova_midia, false),
         midia_propria = midia_propria and not coalesce(p_nova_midia, false)
   where id = p_id and clinica_id = v_clinica and status in ('aprovacao','agendado','falhou');
  if not found then raise exception 'Este post não pode ser refeito agora.'; end if;
end $$;

-- Anota o gasto ANTES de gerar e devolve o número da anotação. null = passaria do teto do mês.
create or replace function public.marketing_gastar(p_clinica uuid, p_post uuid, p_valor numeric, p_texto text)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_teto numeric; v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_clinica::text, 31)); -- pode ainda não haver linha para travar
  select limite_mensal_usd into v_teto from public.marketing_config where clinica_id = p_clinica;
  if public.marketing_gasto_mes(p_clinica) + p_valor > coalesce(v_teto, 10) then return null; end if;
  insert into public.marketing_atividades (clinica_id, post_id, agente, texto, custo_usd) values (p_clinica, p_post, 'diretor', p_texto, p_valor) returning id into v_id;
  return v_id;
end $$;

revoke execute on function public.marketing_publiquei(uuid,integer) from public, anon;
grant execute on function public.marketing_publiquei(uuid,integer) to authenticated;
notify pgrst, 'reload schema';
commit;
