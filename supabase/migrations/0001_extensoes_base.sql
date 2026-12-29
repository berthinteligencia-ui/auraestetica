-- =====================================================================
-- 0001 · Extensões e funções utilitárias
-- =====================================================================
create extension if not exists pgcrypto;
create extension if not exists citext;
create extension if not exists pg_trgm;
create extension if not exists btree_gist;   -- usada na Fase 2 (anti-overbooking de agenda)

-- Mantém updated_at sempre atualizado
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end $$;
