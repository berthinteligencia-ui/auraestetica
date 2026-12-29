-- =====================================================================
-- 0014 · Configuração do WhatsApp (uazapiGO)
-- =====================================================================
-- Uma linha por clínica. Guarda o token da instância CIFRADO (AES-256-GCM no app)
-- e o segredo da URL do webhook (hash para busca + valor cifrado para reexibir).
--
-- Esta tabela NÃO é acessível pelo navegador: RLS ligada, sem nenhuma política para
-- authenticated e sem grants. Só o servidor (service_role), depois de validar que o
-- usuário é admin, lê e escreve — sempre filtrando pela clínica do próprio perfil.
-- =====================================================================

create table public.whatsapp_config (
  clinica_id             uuid primary key references public.clinicas(id) on delete cascade,
  servidor_url           text not null,                       -- https://xxx.uazapi.com
  token_cifrado          text not null,                       -- token da instância (cifrado)
  webhook_segredo_hash   text unique,                         -- sha256 (hex) do segredo da URL
  webhook_segredo_cifrado text,
  webhook_url_base       text,                                -- URL pública do sistema (ex.: https://app.suaclinica.com.br)
  webhook_ativo          boolean not null default false,
  status                 text not null default 'desconectado'
                           check (status in ('desconectado','conectando','conectado','hibernado')),
  numero                 text,                                -- só dígitos (jid.user)
  nome_perfil            text,
  ultimo_evento_em       timestamptz,                         -- último webhook recebido
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (servidor_url ~ '^https://'),
  check ((webhook_segredo_hash is null) = (webhook_segredo_cifrado is null))
);

create trigger whatsapp_config_updated_at before update on public.whatsapp_config
  for each row execute function public.set_updated_at();

alter table public.whatsapp_config enable row level security;
revoke all on public.whatsapp_config from anon, authenticated;
