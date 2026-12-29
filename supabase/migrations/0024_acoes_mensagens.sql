-- =====================================================================
-- 0024 · Ações do WhatsApp Web nas conversas
-- =====================================================================
--   * responder citando, reagir, encaminhar, editar, apagar, favoritar, fixar, entregue/lido.
--   * A linha da mensagem nunca é excluída (reentrega ou reimportação a traria de volta):
--     "apagada" perde texto e arquivo; "oculta" some só da tela do sistema.
-- =====================================================================

alter table public.mensagens
  add column provedor_extras text[],                    -- outros ids da mesma mensagem (resposta em partes, nome antes do áudio)
  add column resposta_a      uuid references public.mensagens(id) on delete set null,
  add column encaminhada     boolean not null default false,
  add column editada_em      timestamptz,
  add column apagada_em      timestamptz,
  add column oculta_em       timestamptz,
  add column favorita        boolean not null default false,
  add column reacao_cliente  text check (length(reacao_cliente) <= 32),
  add column reacao_equipe   text check (length(reacao_equipe) <= 32),
  add column entrega         smallint not null default 0 check (entrega between 0 and 2);  -- 1 = entregue, 2 = lida
create index mensagens_clinica_provedor_idx on public.mensagens (clinica_id, provedor_id);
create index mensagens_extras_idx on public.mensagens using gin (provedor_extras);
create index mensagens_resposta_idx on public.mensagens (resposta_a) where resposta_a is not null;

alter table public.conversas add column fixada_em timestamptz;

-- Mensagem apagada não guarda nem volta a receber arquivo (download em andamento, reimportação)
create or replace function public.mensagens_limpar_apagada()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.midias_apagar (caminho)
    select distinct x from unnest(array[old.midia_caminho, new.midia_caminho]) x where x is not null on conflict do nothing;
  new.midia_mime := null; new.midia_tamanho := null; new.midia_ref_cifrada := null; new.midia_caminho := null;
  new.reacao_cliente := null; new.reacao_equipe := null; new.favorita := false;
  return new;
end $$;
create trigger mensagens_limpar_apagada_trg before update on public.mensagens
  for each row when (new.apagada_em is not null) execute function public.mensagens_limpar_apagada();

-- Dados complementares de uma mensagem já registrada
create or replace function public.mensagem_anotar(p_id uuid, p_extras text[] default null, p_resposta uuid default null, p_encaminhada boolean default false)
returns void language sql security definer set search_path = public as $$
  update public.mensagens m set provedor_extras = coalesce(p_extras, m.provedor_extras),
         resposta_a = coalesce((select r.id from public.mensagens r where r.id = p_resposta and r.conversa_id = m.conversa_id), m.resposta_a),
         encaminhada = m.encaminhada or p_encaminhada
   where m.id = p_id
$$;

create or replace function public.mensagem_contexto(p_conversa uuid, p_provedor_id text, p_citada text, p_encaminhada boolean)
returns void language sql security definer set search_path = public as $$
  update public.mensagens m set encaminhada = p_encaminhada,
         resposta_a = (select r.id from public.mensagens r where r.conversa_id = p_conversa and (r.provedor_id = p_citada or r.provedor_extras @> array[p_citada]) limit 1)
   where m.conversa_id = p_conversa and m.provedor_id = p_provedor_id
$$;

-- O que acontece no WhatsApp com uma mensagem já registrada. p_celular: feito pela clínica (no aparelho).
-- Cada lado só edita e apaga o que é seu, e só dentro da própria conversa.
create or replace function public.mensagem_evento(p_clinica uuid, p_jids text[], p_provedor_id text, p_celular boolean, p_tipo text, p_valor text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  m public.mensagens;
begin
  select x.* into m from public.mensagens x join public.conversas c on c.id = x.conversa_id
   where x.clinica_id = p_clinica and (x.provedor_id = p_provedor_id or x.provedor_extras @> array[p_provedor_id])
     and (p_tipo = 'entrega' or c.jid is null or c.jid = any (p_jids))
   limit 1;
  if not found or m.apagada_em is not null then return false; end if;

  if p_tipo = 'entrega' then
    if m.autor = 'cliente' then return false; end if;
    update public.mensagens set entrega = greatest(entrega, p_valor::smallint) where id = m.id;
  elsif p_tipo = 'reacao' then
    if p_celular then update public.mensagens set reacao_equipe = nullif(p_valor, '') where id = m.id;
    else update public.mensagens set reacao_cliente = nullif(p_valor, '') where id = m.id; end if;
  elsif p_tipo in ('edicao','apagada') then
    -- em resposta enviada em partes, o evento vale só para uma delas: mantém o registro
    if (m.autor = 'cliente') = p_celular or coalesce(cardinality(m.provedor_extras), 0) > 0 then return false; end if;
    if p_tipo = 'edicao' then
      update public.mensagens set texto_cifrado = p_valor, editada_em = now() where id = m.id;
    else
      update public.mensagens set texto_cifrado = p_valor, apagada_em = now() where id = m.id;
    end if;
    if m.autor = 'cliente' then
      -- resposta do assistente em preparo é refeita; se a pergunta foi apagada, não há o que responder
      update public.conversas c set versao = c.versao + 1,
             bot_pendente_em = case when p_tipo = 'apagada' and not exists (
               select 1 from public.mensagens o where o.conversa_id = c.id and o.autor = 'cliente' and o.apagada_em is null and o.created_at >= m.created_at) then null else c.bot_pendente_em end
       where c.id = m.conversa_id;
    end if;
  else
    raise exception 'Evento desconhecido.';
  end if;
  return true;
end $$;

revoke execute on function public.mensagens_limpar_apagada(), public.mensagem_anotar(uuid,text[],uuid,boolean),
  public.mensagem_contexto(uuid,text,text,boolean), public.mensagem_evento(uuid,text[],text,boolean,text,text) from public, anon, authenticated;
grant execute on function public.mensagem_anotar(uuid,text[],uuid,boolean),
  public.mensagem_contexto(uuid,text,text,boolean), public.mensagem_evento(uuid,text[],text,boolean,text,text) to service_role;
notify pgrst, 'reload schema';
