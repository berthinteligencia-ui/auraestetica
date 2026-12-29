-- =====================================================================
-- 0018 · WhatsApp conectado DIRETO ao sistema (sem API de terceiros)
-- =====================================================================
-- O próprio servidor se conecta como "aparelho conectado" (WhatsApp Web, multi-dispositivo).
-- Saem o endereço/token da uazapi e o webhook; entra a sessão do aparelho, cifrada pelo app.
-- As duas tabelas continuam invisíveis para o navegador (RLS sem políticas, sem grants).
-- =====================================================================

alter table public.whatsapp_config
  drop column servidor_url,
  drop column token_cifrado,
  drop column webhook_segredo_hash,
  drop column webhook_segredo_cifrado,
  drop column webhook_url_base,
  drop column webhook_ativo;
alter table public.whatsapp_config
  add column pareado boolean not null default false;   -- há sessão válida: reconectar quando o servidor iniciar
update public.whatsapp_config set status = 'desconectado', numero = null, nome_perfil = null;

-- Credenciais e chaves de criptografia do aparelho (quem tem isto lê e envia como a clínica!)
create table public.whatsapp_sessao (
  clinica_id    uuid not null references public.clinicas(id) on delete cascade,
  chave         text not null,                          -- 'creds' ou '<tipo>:<id>'
  valor_cifrado text not null,                          -- AES-256-GCM (aplicação)
  updated_at    timestamptz not null default now(),
  primary key (clinica_id, chave)
);
create trigger whatsapp_sessao_updated_at before update on public.whatsapp_sessao
  for each row execute function public.set_updated_at();
alter table public.whatsapp_sessao enable row level security;
revoke all on public.whatsapp_sessao from anon, authenticated;

-- ---------------------------------------------------------------------
-- Lembretes e campanhas só saem da fila com o WhatsApp CONECTADO. Antes bastava haver
-- configuração: com o aparelho fora do ar, cada envio viraria "falhou" sem chance de sair depois.
-- ---------------------------------------------------------------------
do $$
declare
  f record;
  v_novo text;
begin
  for f in select * from (values
      ('public.lembretes_reservar(integer)', 'w.clinica_id = l.clinica_id)', 'w.clinica_id = l.clinica_id and w.status = ''conectado'')'),
      ('public.campanhas_reservar(integer)', 'w.clinica_id = d.clinica_id)', 'w.clinica_id = d.clinica_id and w.status = ''conectado'')')
    ) as t(assinatura, de, para)
  loop
    v_novo := replace(pg_get_functiondef(f.assinatura::regprocedure), f.de, f.para);
    if position(f.para in v_novo) = 0 then raise exception 'Trecho esperado não encontrado em %', f.assinatura; end if;
    execute v_novo;
  end loop;
end $$;
