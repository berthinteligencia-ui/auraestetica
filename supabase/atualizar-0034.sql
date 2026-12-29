-- Atualização 0034 (comportamento do assistente de IA). Rode depois da atualizar-0033.sql. Pode rodar de novo sem problema.
begin;
-- =====================================================================
-- 0034 · Comportamento do assistente de IA
-- =====================================================================
--   * Texto livre do administrador sobre o jeito de falar e agir (tom, emojis, tamanho).
--   * Vale acima do estilo padrão, nunca acima das regras de segurança e de agenda (ver prompt.ts).
-- =====================================================================
alter table public.config_agente
  add column if not exists comportamento text not null default '' check (length(comportamento) <= 3000);
notify pgrst, 'reload schema';
commit;
