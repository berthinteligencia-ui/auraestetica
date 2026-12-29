-- =====================================================================
-- 0022 · Escolha da IA do assistente (Claude ou Gemini), modelo e chave
-- =====================================================================
-- A chave fica em tabela à parte, cifrada pelo app e invisível para o navegador
-- (RLS sem políticas, sem grants). Para a tela só vão os 4 últimos caracteres.
-- =====================================================================

alter table public.config_agente
  add column provedor text not null default 'claude' check (provedor in ('claude','gemini')),
  add column modelo text not null default 'claude-opus-5-6' check (modelo ~ '^[A-Za-z0-9._-]{1,100}$');

create table public.agente_chaves (
  clinica_id     uuid not null references public.clinicas(id) on delete cascade,
  provedor       text not null check (provedor in ('claude','gemini')),
  chave_cifrada  text not null,
  final          text not null check (length(final) <= 4),
  updated_at     timestamptz not null default now(),
  primary key (clinica_id, provedor)
);
create trigger agente_chaves_updated_at before update on public.agente_chaves
  for each row execute function public.set_updated_at();
alter table public.agente_chaves enable row level security;
revoke all on public.agente_chaves from anon, authenticated;
notify pgrst, 'reload schema';
