-- Atualização 0033 (telas na Vercel). Rode depois da atualizar-0032.sql. Pode rodar de novo sem problema.
begin;
-- =====================================================================
-- 0033 · Telas na Vercel, WhatsApp no computador que fica ligado
-- =====================================================================
--   * As telas deixam pedidos em whatsapp_pedidos; o computador ("motor") atende e responde ali mesmo.
--   * Conteúdo e respostas são cifrados pela aplicação. Só o servidor (service_role) acessa.
--   * Prazos são contados pelo relógio do banco, não pelo de cada máquina.
--   * Cada pedido é entregue a um motor só, uma única vez. Vencido ou cancelado, nunca é executado.
-- =====================================================================
create table if not exists public.whatsapp_pedidos (
  id                uuid primary key default gen_random_uuid(),
  clinica_id        uuid not null references public.clinicas(id) on delete cascade,
  dados_cifrados    text not null,
  status            text not null default 'pendente' check (status in ('pendente','executando','feito','cancelado')),
  resultado_cifrado text,
  created_at        timestamptz not null default now(),
  expira_em         timestamptz not null default now() + interval '20 seconds'
);
create index if not exists whatsapp_pedidos_fila_idx on public.whatsapp_pedidos (created_at) where status = 'pendente';

-- Última situação publicada pelo motor (com o QR code, por isso cifrada)
create table if not exists public.whatsapp_situacao (
  clinica_id     uuid primary key references public.clinicas(id) on delete cascade,
  dados_cifrados text not null
);
-- Uma linha só: quando o motor deu sinal pela última vez
create table if not exists public.whatsapp_motor (
  id       boolean primary key default true check (id),
  visto_em timestamptz not null default now()
);

alter table public.whatsapp_pedidos enable row level security;
alter table public.whatsapp_situacao enable row level security;
alter table public.whatsapp_motor enable row level security;
revoke all on public.whatsapp_pedidos, public.whatsapp_situacao, public.whatsapp_motor from anon, authenticated;

-- Chamada pelo motor a cada 1 a 3 segundos: dá sinal de vida, limpa o que ficou velho e pega os próximos pedidos.
create or replace function public.whatsapp_pedidos_reservar(p_limite integer)
returns table (id uuid, clinica_id uuid, dados_cifrados text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_sinal boolean;
begin
  insert into public.whatsapp_motor as m (id) values (true)
    on conflict (id) do update set visto_em = now() where m.visto_em < now() - interval '15 seconds'
    returning true into v_sinal;
  if v_sinal then delete from public.whatsapp_pedidos p where p.created_at < now() - interval '10 minutes'; end if;
  return query
    with proximos as (
      select p.id from public.whatsapp_pedidos p
       where p.status = 'pendente' and p.expira_em > now()
       order by p.created_at limit p_limite for update skip locked
    ), pegos as (
      update public.whatsapp_pedidos p set status = 'executando' from proximos x where p.id = x.id
      returning p.id, p.clinica_id, p.dados_cifrados, p.created_at
    )
    select g.id, g.clinica_id, g.dados_cifrados from pegos g order by g.created_at;
end $$;

-- true = ninguém tinha começado e agora ninguém começa mais
create or replace function public.whatsapp_pedido_cancelar(p_id uuid)
returns boolean language sql security definer set search_path = public as $$
  with c as (update public.whatsapp_pedidos set status = 'cancelado' where id = p_id and status = 'pendente' returning 1)
  select exists (select 1 from c);
$$;

create or replace function public.whatsapp_situacao_ler(p_clinica uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'vivo', coalesce((select visto_em > now() - interval '60 seconds' from public.whatsapp_motor), false),
    'dados', (select dados_cifrados from public.whatsapp_situacao where clinica_id = p_clinica));
$$;

revoke execute on function public.whatsapp_pedidos_reservar(integer) from public, anon, authenticated;
revoke execute on function public.whatsapp_pedido_cancelar(uuid) from public, anon, authenticated;
revoke execute on function public.whatsapp_situacao_ler(uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_pedidos_reservar(integer), public.whatsapp_pedido_cancelar(uuid), public.whatsapp_situacao_ler(uuid) to service_role;
notify pgrst, 'reload schema';
commit;
