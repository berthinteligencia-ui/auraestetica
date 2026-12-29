-- =====================================================================
-- 0007 · Provisionamento de nova clínica
-- Ao criar uma clínica, nascem automaticamente o funil e as tags padrão.
-- =====================================================================

create or replace function public.provisionar_clinica()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  insert into public.etapas_funil (clinica_id, slug, nome, ordem, cor) values
    (new.id, 'novo',        'Novo',        1, '#64748b'),
    (new.id, 'em_conversa', 'Em conversa', 2, '#3b82f6'),
    (new.id, 'agendado',    'Agendado',    3, '#8b5cf6'),
    (new.id, 'compareceu',  'Compareceu',  4, '#22c55e'),
    (new.id, 'recorrente',  'Recorrente',  5, '#14b8a6'),
    (new.id, 'perdido',     'Perdido',     6, '#ef4444');

  insert into public.tags (clinica_id, nome, cor, categoria) values
    (new.id, 'Inadimplente',      '#ef4444', 'financeiro'),
    (new.id, 'Origem: WhatsApp',  '#22c55e', 'origem'),
    (new.id, 'Origem: Indicação', '#f59e0b', 'origem'),
    (new.id, 'Origem: Instagram', '#ec4899', 'origem'),
    (new.id, 'VIP',               '#8b5cf6', 'status');
  return new;
end $$;

create trigger clinicas_provisionar
  after insert on public.clinicas
  for each row execute function public.provisionar_clinica();
