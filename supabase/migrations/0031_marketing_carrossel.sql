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
