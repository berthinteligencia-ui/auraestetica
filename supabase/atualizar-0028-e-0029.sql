-- Atualização 0028 (Google Agenda) e 0029 (widget do iPhone). Rode tudo de uma vez. Se já rodou, rode de novo: não tem problema.
begin;
-- =====================================================================
-- 0028 · Credenciais do Google Agenda pela tela
-- =====================================================================
-- ID e chave secreta do aplicativo criado pela clínica no Google. A chave fica cifrada pelo app e
-- invisível para o navegador (RLS sem políticas, sem grants): só service_role.
-- =====================================================================

create table if not exists public.google_app (
  clinica_id             uuid primary key references public.clinicas(id) on delete cascade,
  client_id              text not null check (length(client_id) between 10 and 200),
  client_secret_cifrado  text not null,
  updated_at             timestamptz not null default now()
);
drop trigger if exists google_app_updated_at on public.google_app;
create trigger google_app_updated_at before update on public.google_app
  for each row execute function public.set_updated_at();
alter table public.google_app enable row level security;
revoke all on public.google_app from anon, authenticated;
grant select, insert, update, delete on public.google_app to service_role;
notify pgrst, 'reload schema';

-- =====================================================================
-- 0029 · Resumo para o widget do iPhone
-- =====================================================================
-- O widget lê direto do Supabase, com um código de acesso da clínica (256 bits), porque o sistema pode
-- estar só na rede local. O código só serve para esta função: um resumo curto, somente leitura, sem
-- telefone, sobrenome ou conversa. Trocar ou apagar o código corta o acesso na hora.
-- =====================================================================

create table if not exists public.widget_acessos (
  clinica_id     uuid primary key references public.clinicas(id) on delete cascade,
  token_hash     text not null unique,
  token_cifrado  text not null,        -- para montar de novo o código do widget na tela do administrador
  usado_em       timestamptz,
  created_at     timestamptz not null default now()
);
alter table public.widget_acessos enable row level security;
revoke all on public.widget_acessos from anon, authenticated;
grant select, insert, update, delete on public.widget_acessos to service_role;

create or replace function public.widget_resumo(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid;
  v_nome text;
  v_fuso text;
  v_pedidos jsonb;
  v_cancelados jsonb;
begin
  update public.widget_acessos set usado_em = now()
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') returning clinica_id into v_clinica;
  if v_clinica is null then return null; end if;
  select nome, fuso_horario into v_nome, v_fuso from public.clinicas where id = v_clinica;

  -- depende da equipe: pedido que o assistente passou adiante, ou "remarcar" em resposta a um lembrete
  with itens as (
    select cl.nome, coalesce(btrim(substring(c.motivo_transbordo from 'Tratamento: ([^\n]+)')), 'Precisa de resposta') as texto,
           coalesce((select max(a.created_at) from public.alertas a where a.conversa_id = c.id and a.tipo = 'atendimento'), c.ultima_mensagem_em) as desde
      from public.conversas c join public.clientes cl on cl.id = c.cliente_id
     where c.clinica_id = v_clinica and c.status = 'aberta' and c.motivo_transbordo is not null
    union all
    select cl.nome, 'Remarcar ' || s.nome, l.resposta_em
      from public.lembretes l join public.clientes cl on cl.id = l.cliente_id
      join public.agendamentos g on g.id = l.agendamento_id join public.servicos s on s.id = g.servico_id
     where l.clinica_id = v_clinica and l.resposta = 'remarcar' and l.resolvido_em is null and g.inicio > now() and g.status in ('pre_agendado','confirmado')
  ), ordem as (select *, row_number() over (order by desde) as n from itens)
  select jsonb_build_object('total', count(*), 'itens', coalesce(jsonb_agg(jsonb_build_object(
           'nome', left(split_part(btrim(nome), ' ', 1), 20), 'texto', left(texto, 40), 'desde', desde) order by n) filter (where n <= 6), '[]'))
    into v_pedidos from ordem;

  with ordem as (
    select cl.nome, s.nome as servico, g.inicio, g.motivo_cancelamento as motivo, row_number() over (order by g.cancelado_em desc) as n
      from public.agendamentos g join public.clientes cl on cl.id = g.cliente_id join public.servicos s on s.id = g.servico_id
     where g.clinica_id = v_clinica and g.status = 'cancelado' and g.cancelado_em > now() - interval '3 days'
  )
  select jsonb_build_object('total', count(*), 'itens', coalesce(jsonb_agg(jsonb_build_object(
           'nome', left(split_part(btrim(nome), ' ', 1), 20), 'texto', left(servico, 40),
           'quando', to_char(inicio at time zone v_fuso, 'DD/MM HH24:MI'),
           'por', case motivo when 'cancelado_pelo_cliente' then 'pelo cliente' when 'sinal_expirado' then 'prazo do sinal' end) order by n) filter (where n <= 6), '[]'))
    into v_cancelados from ordem;

  return jsonb_build_object('clinica', v_nome, 'pedidos', v_pedidos, 'cancelados', v_cancelados);
end $$;
revoke execute on function public.widget_resumo(text) from public, authenticated;
grant execute on function public.widget_resumo(text) to anon;
notify pgrst, 'reload schema';
commit;
