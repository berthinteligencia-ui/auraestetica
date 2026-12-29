-- =====================================================================
-- 0020 · Importação do histórico recente do WhatsApp (ao parear o aparelho)
-- =====================================================================
-- Mensagens antigas entram sem efeitos: não contam como não lidas, não acionam o assistente e
-- não mexem em conversa que já existe. Conversa criada aqui nasce COM A EQUIPE (o assistente não
-- responde contato antigo sem alguém devolver) e o contato novo fica FORA do funil.
-- =====================================================================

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
  -- mesma trava da entrada ao vivo: não cria o mesmo lead duas vezes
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

  insert into public.mensagens (clinica_id, conversa_id, provedor_id, autor, tipo, texto_cifrado, status, created_at)
    select p_clinica, v_conv.id, m->>'id', case when (m->>'celular')::boolean then 'celular' else 'cliente' end, m->>'tipo',
           m->>'texto', case when (m->>'celular')::boolean then 'enviada' else 'recebida' end, least((m->>'quando')::timestamptz, now())
      from jsonb_array_elements(p_mensagens) m
    on conflict do nothing;
  get diagnostics v_n = row_count;
  update public.conversas set ultima_mensagem_em = greatest(ultima_mensagem_em, v_ultima) where id = v_conv.id;
  return v_n;
end $$;

-- Os nomes chegam em um pacote separado, às vezes depois das mensagens.
create or replace function public.conversa_nomear(p_clinica uuid, p_contatos jsonb)
returns void language sql security definer set search_path = public as $$
  update public.clientes c set nome = left(btrim(x.nome), 80)
    from jsonb_to_recordset(p_contatos) as x(telefone text, nome text)
   where c.clinica_id = p_clinica and c.telefone_e164 = x.telefone and c.nome = 'Contato do WhatsApp'
     and c.anonimizado_em is null and btrim(x.nome) <> ''
$$;

revoke execute on function public.conversa_importar(uuid,text,text[],text,jsonb), public.conversa_nomear(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.conversa_importar(uuid,text,text[],text,jsonb), public.conversa_nomear(uuid,jsonb) to service_role;
notify pgrst, 'reload schema';
