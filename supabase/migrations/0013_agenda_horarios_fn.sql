-- =====================================================================
-- 0013 · Salvar o expediente semanal de um profissional de forma atômica
-- p_blocos: [{"dia_semana":1,"hora_inicio":"08:00","hora_fim":"12:00"}, ...]
-- Substitui todos os blocos do profissional (tudo ou nada). Só admin.
-- =====================================================================
create or replace function public.salvar_horarios_profissional(p_profissional uuid, p_blocos jsonb)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_clinica uuid := public.auth_clinica_id();
  b jsonb;
begin
  if not public.tem_papel('admin') then
    raise exception 'Apenas administradores alteram o expediente.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profissionais where id = p_profissional and clinica_id = v_clinica) then
    raise exception 'Profissional não encontrado.';
  end if;
  if jsonb_typeof(p_blocos) <> 'array' then
    raise exception 'Formato de horários inválido.';
  end if;

  delete from public.horarios_trabalho where profissional_id = p_profissional and clinica_id = v_clinica;

  for b in select * from jsonb_array_elements(p_blocos) loop
    begin
      insert into public.horarios_trabalho (clinica_id, profissional_id, dia_semana, hora_inicio, hora_fim)
      values (v_clinica, p_profissional, (b->>'dia_semana')::smallint, (b->>'hora_inicio')::time, (b->>'hora_fim')::time);
    exception
      when exclusion_violation then
        raise exception 'Há blocos de horário sobrepostos no mesmo dia.';
      when check_violation then
        raise exception 'O horário final deve ser depois do inicial.';
    end;
  end loop;
end $$;

revoke all on function public.salvar_horarios_profissional(uuid, jsonb) from public, anon;
grant execute on function public.salvar_horarios_profissional(uuid, jsonb) to authenticated;
