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
