-- =====================================================================
-- 0021 · Imagens, áudios e PDFs nas conversas
-- =====================================================================
--   * O arquivo vai para o Storage (bucket privado "conversas", criado pelo servidor), CIFRADO pelo app.
--   * midia_ref_cifrada guarda como baixar do WhatsApp: o arquivo pode ser buscado depois.
--   * Apagar a mensagem (ex.: anonimização LGPD) põe o arquivo na fila de exclusão.
-- =====================================================================

alter table public.mensagens
  add column midia_mime text check (midia_mime ~ '^(image/(jpeg|png|webp|gif)|audio/[a-z0-9.+-]+|application/pdf)$'),
  add column midia_tamanho bigint check (midia_tamanho >= 0),
  add column midia_ref_cifrada text,
  add column midia_caminho text;

create table public.midias_apagar (
  caminho     text primary key,
  created_at  timestamptz not null default now()
);
alter table public.midias_apagar enable row level security;
revoke all on public.midias_apagar from anon, authenticated;

create or replace function public.mensagens_apagar_midia()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.midias_apagar (caminho) values (old.midia_caminho) on conflict do nothing;
  return null;
end $$;
create trigger mensagens_apagar_midia_trg after delete on public.mensagens
  for each row when (old.midia_caminho is not null) execute function public.mensagens_apagar_midia();
revoke execute on function public.mensagens_apagar_midia() from public, anon, authenticated;

-- Mesma função da 0020, agora com os dados da mídia. Reimportar completa a mídia de mensagens antigas.
create or replace function public.conversa_importar(p_clinica uuid, p_jid text, p_telefones text[], p_nome text, p_mensagens jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_conv public.conversas;
  v_cliente uuid;
  v_ultima timestamptz;
  v_n integer;
begin
  select least(max((m->>'quando')::timestamptz), now()) into v_ultima from jsonb_array_elements(p_mensagens) m;
  if v_ultima is null or coalesce(cardinality(p_telefones), 0) = 0 then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended('conversa:' || p_clinica::text, 0));

  select * into v_conv from public.conversas where clinica_id = p_clinica and jid = p_jid;
  if not found then
    select id into v_cliente from public.clientes
     where clinica_id = p_clinica and telefone_e164 = any (p_telefones) and anonimizado_em is null
     order by array_position(p_telefones, telefone_e164) limit 1;
    if v_cliente is null then
      insert into public.clientes (clinica_id, nome, telefone_e164, origem, status)
        values (p_clinica, coalesce(nullif(left(btrim(p_nome), 80), ''), 'Contato do WhatsApp'), p_telefones[1], 'WhatsApp (histórico)', 'lead')
        returning id into v_cliente;
    end if;
    select * into v_conv from public.conversas where clinica_id = p_clinica and cliente_id = v_cliente;
    if v_conv.id is null then
      insert into public.conversas (clinica_id, cliente_id, jid, modo, ultima_mensagem_em)
        values (p_clinica, v_cliente, p_jid, 'humano', v_ultima) returning * into v_conv;
    end if;
  end if;

  insert into public.mensagens (clinica_id, conversa_id, provedor_id, autor, tipo, texto_cifrado, status, created_at, midia_mime, midia_tamanho, midia_ref_cifrada)
    select distinct on (m->>'id') p_clinica, v_conv.id, m->>'id', case when (m->>'celular')::boolean then 'celular' else 'cliente' end, m->>'tipo',
           m->>'texto', case when (m->>'celular')::boolean then 'enviada' else 'recebida' end, least((m->>'quando')::timestamptz, now()),
           m->>'midia_mime', (m->>'midia_tamanho')::bigint, m->>'midia_ref'
      from jsonb_array_elements(p_mensagens) m
    on conflict (conversa_id, provedor_id) where provedor_id is not null do update
      set midia_mime = excluded.midia_mime, midia_tamanho = excluded.midia_tamanho, midia_ref_cifrada = excluded.midia_ref_cifrada
      where mensagens.midia_ref_cifrada is null and excluded.midia_ref_cifrada is not null;
  get diagnostics v_n = row_count;
  update public.conversas set ultima_mensagem_em = greatest(ultima_mensagem_em, v_ultima) where id = v_conv.id;
  return v_n;
end $$;
notify pgrst, 'reload schema';
