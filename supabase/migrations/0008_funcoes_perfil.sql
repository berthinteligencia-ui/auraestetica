-- =====================================================================
-- 0008 · Registro do último acesso do usuário logado
-- (usuários não têm UPDATE direto na própria linha; só via função)
-- =====================================================================
create or replace function public.registrar_ultimo_acesso()
returns void
language sql security definer
set search_path = public
as $$
  update public.usuarios set ultimo_acesso = now() where id = auth.uid() and ativo
$$;

revoke all on function public.registrar_ultimo_acesso() from public;
revoke execute on function public.registrar_ultimo_acesso() from anon;
grant execute on function public.registrar_ultimo_acesso() to authenticated;
