-- Atualização 0032 (aprovar post sem a identificação do profissional). Rode depois da atualizar-0030-e-0031.sql. Pode rodar de novo sem problema.
begin;
-- =====================================================================
-- 0032 · Aprovar post sem a identificação do profissional
-- =====================================================================
--   * marketing_aprovar e marketing_publiquei continuam exigindo a identificação.
--   * Só quem declara estar ciente (caixa na tela) usa a função nova, e o post guarda isso
--     em sem_identificacao, junto de aprovado_por e aprovado_em.
-- =====================================================================
alter table public.marketing_posts add column if not exists sem_identificacao boolean not null default false;

-- Uso interno: ninguém chama direto
create or replace function public.marketing_aprovar_interno(p_id uuid, p_versao integer, p_publicar_em timestamptz, p_ciente boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid := public.marketing_exigir_admin();
  p public.marketing_posts;
  v_assinatura text;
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
  select nullif(btrim(c.assinatura), '') into v_assinatura from public.marketing_config c where c.clinica_id = v_clinica;
  if v_assinatura is null and not coalesce(p_ciente, false) then
    raise exception 'Preencha a identificação do profissional em Configurar equipe. Ela é obrigatória na publicidade em saúde.';
  end if;
  v_texto := concat_ws(E'\n\n', btrim(p.legenda), v_assinatura, nullif(array_to_string(p.hashtags, ' '), ''));
  if length(v_texto) > 2200 then raise exception 'O texto passou de 2.200 caracteres, o limite do Instagram. Encurte a legenda.'; end if;
  update public.marketing_posts
     set status = 'agendado', aprovado_por = auth.uid(), aprovado_em = now(), texto_final = v_texto, sem_identificacao = v_assinatura is null,
         publicar_em = coalesce(p_publicar_em, now()), erro = null, tentativas = 0, reserva = null, reservado_ate = null,
         container_id = null, publicando_desde = null, publish_enviado_em = null
   where id = p_id;
end $$;

create or replace function public.marketing_aprovar(p_id uuid, p_versao integer, p_publicar_em timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.marketing_aprovar_interno(p_id, p_versao, p_publicar_em, false);
end $$;

-- p_ja_publiquei: a pessoa publicou pelo aplicativo; nada entra na fila de envio
create or replace function public.marketing_aprovar_ciente(p_id uuid, p_versao integer, p_publicar_em timestamptz default null, p_ja_publiquei boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.marketing_aprovar_interno(p_id, p_versao, p_publicar_em, true);
  if p_ja_publiquei then
    update public.marketing_posts set status = 'publicado', publicado_em = now() where id = p_id;
  end if;
end $$;

revoke execute on function public.marketing_aprovar_interno(uuid,integer,timestamptz,boolean) from public, anon, authenticated;
revoke execute on function public.marketing_aprovar_ciente(uuid,integer,timestamptz,boolean) from public, anon;
grant execute on function public.marketing_aprovar_ciente(uuid,integer,timestamptz,boolean) to authenticated;
notify pgrst, 'reload schema';
commit;
