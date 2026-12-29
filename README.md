# Painel da Clínica

Sistema web de gestão para clínicas (agenda, CRM, atendimento por WhatsApp com agente de IA e financeiro).
Construído por fases — **implementadas: 1, 2, 3, 4, 5b, 6 e 6b**. Ainda **não existe**: pagamentos/financeiro (5).

| Fase | Escopo | Status |
|---|---|---|
| 1 | Estrutura, banco, auth, perfis, cadastros (serviços, profissionais, salas, clientes, usuários) | ✅ implementada |
| 2 | Agenda completa no painel (trava anti-duplicidade no banco) | ✅ implementada |
| 3 | WhatsApp conectado direto ao sistema (QR code) e caixa de entrada com CRM | ✅ implementada (nunca pareada com um número real) |
| 4 | Agente de IA com ferramentas + transbordo humano | ✅ implementada (nunca executada contra a API real) |
| 5 | Pagamentos (Asaas) + webhooks + financeiro | pendente |
| 5b | Lembretes automáticos (módulo 8) | ✅ implementada |
| 6 | CRM (funil, tags, campanhas), importação/exportação CSV, dashboard, relatórios | ✅ implementada |
| 6b | Integração Google Agenda (módulo 9) | ✅ implementada (nunca executada contra o Google real) |
| 8 | Equipe de marketing com IA e publicação no Instagram | ✅ implementada (nunca executada contra o Instagram e o Gemini reais) |
| 7 | Testes ponta a ponta, documentação final | pendente |

## Stack

Next.js 16 (App Router, `proxy.ts`) · TypeScript · Tailwind 4 · shadcn/ui (Base UI) · Supabase (Postgres + Auth + RLS) · Zod · Vitest + PGlite.

## Perfis de acesso

| Perfil | Pode |
|---|---|
| **admin** | Tudo: usuários, dados da clínica, serviços, profissionais, salas, clientes, logs, anonimização LGPD |
| **atendente** | Criar/editar clientes, consentimentos, tags, notas; ver serviços/profissionais/salas |
| **profissional** | Ver clientes, serviços e equipe; escrever notas internas |
| **financeiro** | Ver clientes, serviços e equipe (cobranças/caixa chegam na Fase 5) |

Aplicado em **três camadas**: menu (`src/lib/auth/papeis.ts`), páginas/Server Actions (`exigirPerfil` / `exigirPerfilAcao`) e **RLS no banco** — a RLS é a barreira que vale; as outras são conveniência.

## Como rodar

### 1. Pré-requisitos
Node 20+ e um projeto Supabase (cloud) **ou** Supabase local (`npx supabase init && npx supabase start`, requer Docker).

### 2. Variáveis de ambiente
```bash
cp .env.example .env.local   # preencha; todas estão documentadas no arquivo
```
Gere as chaves de criptografia (comandos no próprio `.env.example`). **Faça backup de `ENCRYPTION_KEY`**: sem ela os CPFs e notas cifrados não podem ser lidos.

### 3. Banco de dados
Aplique `supabase/migrations/*.sql` em ordem (`0001` … `0033`):
```bash
npx supabase link --project-ref SEU_REF     # projeto cloud
npx supabase db push
```
(ou cole os arquivos no SQL Editor do Supabase, na ordem).

### 4. Configuração do Supabase Auth (importante)
- **Authentication → Providers → Email:** *desative* "Allow new users to sign up". Não há cadastro público; usuários entram por convite do admin.
- **Authentication → URL Configuration:** `Site URL` = URL do app; inclua `…/auth/confirm` em *Redirect URLs*.
- **Authentication → Email Templates:** os links precisam usar o fluxo `token_hash` (rota `/auth/confirm`):
  - *Invite user:* `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite&next=/definir-senha`
  - *Reset password:* `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/definir-senha`
- Configure um SMTP próprio (o padrão do Supabase tem limite baixo de e-mails).

### 5. Primeiro acesso
```bash
npm install
npm run criar-admin -- --clinica "Minha Clínica" --nome "Seu Nome" --email voce@clinica.com --senha "SenhaForte123"
npm run dev     # http://localhost:3000
```
Sem `--senha`, o script envia convite por e-mail. Para **dados de demonstração**: `npm run seed` (clínica fictícia com 1 usuário de cada perfil, profissionais, serviços e 15 clientes; `-- --dry-run` mostra o plano sem gravar). Nunca rode o seed em produção.

## Scripts

| Comando | O que faz |
|---|---|
| `npm run dev` / `build` / `start` | Next.js |
| `npm test` | Testes (Vitest): banco/RLS em Postgres embutido, criptografia, validações, schemas |
| `npm run typecheck` · `npm run lint` | Verificações estáticas |
| `npm run criar-admin` · `npm run seed` | Scripts de bootstrap (usam a service role) |

## Testes

`tests/db` sobe um Postgres em memória (PGlite) com um *shim* do Supabase (`auth.uid()`, roles, grants) e aplica **as migrations reais**. Cobre: isolamento entre clínicas, matriz de papéis, último admin, imutabilidade de consentimentos/logs, auditoria, anonimização LGPD, constraints e os dados do seed. **Não substitui** testes contra um Supabase real (PostgREST/Auth) — ver limitações.

## Agenda (Fase 2)

- **Visões** dia/semana/mês, filtros por profissional/sala, arrastar-e-soltar para remarcar, clique no horário vazio para agendar, sombreamento do expediente e dos bloqueios.
- **Regras no banco** (não só na tela): exclusão por intervalo impede dois agendamentos no mesmo profissional ou sala; máquina de estados (pré-agendado → confirmado → em atendimento → concluído; faltou/cancelado liberam o horário); antecedência mínima, janela máxima, limite de remarcações e intervalo pós-serviço vêm de `config_agenda`. **Encaixe** ignora expediente/antecedência, mas nunca bloqueios, conflitos ou o passado.
- Cálculo de horários livres em SQL (`horarios_disponiveis`), no fuso da clínica; funções internas `agenda_*` (somente `service_role`) já prontas para o agente de IA e os jobs das próximas fases.
- **Bloqueios/folgas**, **lista de espera** (com atalho "Agendar"), **expediente** por profissional (`/profissionais/:id/horarios`) e **regras da agenda** (`/configuracoes/agenda`).
- Profissional só vê/atualiza a própria agenda e os clientes que atende; observações do agendamento não vão para o log de auditoria.
- Pré-agendamento com sinal expira (`agenda_liberar_expirados`); o job que chama essa função e a cobrança do sinal chegam nas Fases 5/5b.

## Hospedagem

A conexão com o WhatsApp vive na memória de um processo, então **um computador (ou VPS) precisa ficar ligado** rodando o sistema: `npm run build && npm start`, uma única instância, com reinício automático. Duas instâncias derrubam a conexão uma da outra; não rode `npm run dev` com o mesmo banco enquanto a produção estiver ligada.

### Telas na Vercel (opcional)

O mesmo código roda nos dois lugares. Na Vercel (variável `VERCEL`, criada por ela) ficam só as telas: `src/lib/modo.ts` impede abrir o WhatsApp e rodar as rotinas. O computador ligado é o "motor".

```
navegador ─> Vercel (telas) ─> Supabase <─ computador ligado (WhatsApp, assistente, lembretes, campanhas, marketing, Google)
```

- As telas deixam pedidos em `whatsapp_pedidos` (`whatsapp/fila.ts`); o motor consulta a fila a cada 1 a 3 s (`whatsapp/motor.ts`) e responde. O computador não precisa de porta aberta nem endereço fixo. Conteúdo e QR code são cifrados com a `ENCRYPTION_KEY`.
- Com o computador desligado, agenda, clientes e relatórios continuam; o WhatsApp aparece desconectado. Pedido não iniciado em 10 s é cancelado e nunca sai depois. Iniciado e sem resposta, não é repetido.
- Arquivo acima de 4 MB vai do navegador direto ao Supabase (a Vercel corta em 4,5 MB), em lugar provisório: é conferido, cifrado e apagado na hora; se a pessoa desistir, a limpeza apaga em 20 minutos.

**Passo a passo**

1. No Supabase, em SQL Editor, rode `supabase/atualizar-0033.sql`.
2. No computador, atualize o código e reinicie o sistema.
3. Em vercel.com: **Add New → Project** e importe o repositório. Não mude os comandos de build: o `vercel.json` usa `npm run build:vercel`, que grava no código a trava "só telas". Em **Settings → Environment Variables**, deixe marcada a opção de acesso às variáveis de sistema (*System Environment Variables*): os links de convite usam o endereço que vem dela.
4. **Antes de clicar em Deploy** (as `NEXT_PUBLIC_*` são gravadas na compilação; se preencher depois, faça um novo deploy), em **Environment Variables**, copie do `.env.local` do computador, com valores **idênticos**: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ENCRYPTION_KEY`, `CPF_HASH_PEPPER` e, se existirem, `CONSENTIMENTO_VERSAO_TERMO`, `ANTHROPIC_API_KEY`, `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`. Chave diferente deixa CPFs, notas e mensagens ilegíveis. `NEXT_PUBLIC_APP_URL` só é necessária com domínio próprio.
5. Depois do primeiro deploy, no Supabase, em **Authentication → URL Configuration**: *Site URL* = endereço da Vercel; em *Redirect URLs*, acrescente `https://SEU-ENDERECO/auth/confirm`.
6. Se usa o Google Agenda, acrescente `https://SEU-ENDERECO/api/google/callback` aos URIs de redirecionamento no Google Cloud.

`vercel.json` põe as funções em `pdx1`, ao lado do banco (us-west-2). Se o projeto do Supabase mudar de região, troque também. As telas precisam de `fluid` ligado (já está no arquivo): enviar um arquivo pode levar mais de um minuto.

### Rotinas

O próprio servidor executa as rotinas a cada minuto: sinais vencidos, respostas pendentes do assistente, lembretes, campanhas e Google. Não é preciso cron. A rota `/api/jobs/executar` (`Authorization: Bearer <CRON_SECRET>`) continua disponível como opção.

## WhatsApp, conversas, assistente, lembretes e campanhas

- **Conexão direta** (Configurações → WhatsApp): o sistema entra como "aparelho conectado", pelo mesmo protocolo do WhatsApp Web (biblioteca [Baileys](https://github.com/WhiskeySockets/Baileys)), por QR code ou código de pareamento. Não há API, token, webhook nem servidor de terceiros. A sessão fica cifrada no banco (`whatsapp_sessao`) e reconecta sozinha após reiniciar. **Não é oficial:** o WhatsApp pode bloquear números que usam esse tipo de conexão, sobretudo com envio em massa.
- **Conversas** (`/conversas`, admin e atendente): caixa de entrada com a ficha ao lado (etapa do funil, tags, consultas). Quem escreve pela primeira vez vira lead. O cliente recebe cada mensagem com o nome de quem escreveu (`*Nome:*`), da equipe ou do assistente. Mensagens cifradas; imagens, áudios e PDFs de até 25 MB são guardados cifrados no Supabase Storage (bucket privado `conversas`, criado sozinho) e apagados junto com a conversa na anonimização; vídeos e outros documentos aparecem só como marcador. A equipe também envia imagem (JPG/PNG), PDF e áudio de até 16 MB. A exportação LGPD em JSON traz o texto, não os arquivos. Ao parear o aparelho, são importadas as 30 conversas mais recentes do histórico enviado pelo celular (até 100 mensagens cada; `MAX_CONVERSAS` em `src/modules/conversas/historico.ts`). O limite vale só para a importação; mensagens novas entram sempre. O assistente não responde ao histórico importado, só a mensagens novas; e contatos novos entram fora do funil com origem "WhatsApp (histórico)". **Use um número exclusivo da clínica**, senão conversas pessoais entram no CRM. Grupos não são registrados; depois da importação, conversa iniciada pelo celular com quem ainda não tem conversa no sistema também não. A tela atualiza a cada 4 s.
- **Assistente de IA** (Configurações → Assistente de IA; nasce desligado; na própria tela o administrador escolhe **Claude ou Gemini**, cola a chave de API e escolhe o modelo entre os da conta): tira dúvidas com base no cadastro e nas instruções, confirma e cancela consultas. Nunca mostra horários vagos ao cliente: anota o dia e a hora desejados, avisa a equipe, apresenta ao cliente o horário que ela respondeu e só marca ou remarca quando ele aceita (migration 0027). Número cadastrado para avisos nunca é atendido como cliente: o assistente só tira dúvidas dele sobre os pedidos. As regras são conferidas no banco, e ele só alcança consultas do cliente da conversa. Passa para a equipe quando pedem uma pessoa, em todo pedido de agendamento ou remarcação, em falhas ou ao atingir o limite diário. A conversa fica sempre com o assistente: mesmo depois de a equipe responder ou de ele pedir ajuda, ele volta a atender quando o cliente escreve (a migration 0026 mantém o pedido pendente e os avisos). Para calar o assistente, só desligando-o. A chave é testada antes de salvar e fica cifrada em `agente_chaves` (só o servidor lê). O texto das conversas é enviado à empresa escolhida, o que deve constar no aviso de privacidade; o `claude-opus-5-6` exige retenção de 30 dias na Anthropic, e o plano gratuito do Gemini permite ao Google usar os dados: para clientes reais, use conta paga.
- **Lembretes** (`/lembretes`, `/configuracoes/lembretes`): regras por serviço/clínica (padrão 24 h e 2 h), horário silencioso, pesquisa de satisfação, resposta 1/2/3 pelo WhatsApp. Envio **no máximo uma vez** (se cair no meio, aparece como "falhou" e a recepção decide). Não há aprovação de template (isso é da API oficial da Meta) nem status "entregue/lido".
- **Campanhas** (`/campanhas`): só para clientes com **consentimento de marketing** vigente e sem opt-out; o consentimento é conferido de novo na hora do envio. Respeita horário silencioso, teto diário (`config_lembretes.limite_campanha_diario`, padrão 50) e pausa de 1,5–3 s entre mensagens. Todo texto leva o rodapé "Responda SAIR…"; quem responde SAIR/PARAR/STOP é descadastrado e o consentimento revogado fica registrado. **Atenção:** a conexão não é oficial; envio em massa pode bloquear o número.
- **Importar clientes**: `/clientes/importar` (CSV, até 2.000 linhas / 900 KB; telefones repetidos são mantidos). A importação **não cria consentimento**.
- **Exportar clientes (CSV)**: só administrador, sem CPF nem data de nascimento, com defesa contra injeção de fórmulas, e registrada na auditoria.
- **Funil** (`/funil`): agendar move para "Agendado", concluir para "Compareceu" e a 2ª consulta concluída para "Recorrente" (nunca rebaixa); o resto é manual. **Relatórios** (`/relatorios`): confirmação/faltas por serviço e profissional, funil e origem, com CSV.

## Equipe de marketing e Instagram

Em **Campanhas → Equipe de marketing** (admin cria e aprova; atendente só vê). Exige as migrations 0030 e 0031 (`supabase/atualizar-0030-e-0031.sql`). A 0032 (`supabase/atualizar-0032.sql`) permite aprovar sem a identificação do profissional, com declaração de ciência gravada no post.

- **Agentes** (`src/modules/marketing/agentes.ts`): estrategista (temas, formatos e datas), redator (legenda e hashtags), diretor de arte e vídeo (pedido e geração da mídia), revisor (português, mídia e publicidade em saúde; devolve uma vez para correção) e analista (resultados). O publicador é código comum, sem IA. Usam a IA e a chave do assistente do WhatsApp; imagem e vídeo usam sempre a chave do Gemini.
- **Skills**: `skills.ts` adapta skills abertas (MIT) de marketing para Instagram; origem e licenças em `LICENCAS.md`. As fórmulas impróprias para saúde ficaram de fora.
- **Sem Instagram conectado** a equipe trabalha igual: a pessoa baixa os arquivos (na lista ou no post), copia o texto, publica pelo aplicativo e marca “Já publiquei”. A configuração também não é exigida para criar, só a identificação do profissional na aprovação (teto de US$ 10 por mês até configurar).
- **Conversa** (`conversar` em `agentes.ts`, só administrador): cada agente tira dúvidas com a skill dele. Ele não cria nem gasta: no máximo mostra uma proposta com botão. O histórico fica no navegador. Aceita até 3 imagens por mensagem (reduzidas no navegador, não são guardadas no servidor); a primeira pode virar a foto do post ou a capa do carrossel.
- **Carrossel** (`desenhar.ts`): a IA escreve as páginas e o sistema desenha o texto (sharp, fonte do computador), com foto só na capa. Sem chave do Gemini, sem saldo no teto ou se o gerador falhar, a capa sai só com texto.
- **Aprovação humana obrigatória**, garantida no banco: sem aprovação não há como publicar, e mudar texto ou mídia cancela a aprovação. O texto aprovado é congelado, com a identificação do profissional.
- **Publicação no máximo uma vez**: se a resposta do Instagram se perder, o sistema confere e nunca reenvia sozinho. Post com mais de 24 h de atraso (servidor desligado) não é publicado.
- **Instagram** (Configurações → Instagram): API oficial (Instagram Login), com o token gerado no painel da Meta, cifrado em `marketing_instagram` e renovado toda semana. O Instagram busca a mídia por endereço assinado do Supabase (bucket privado `marketing`, criado sozinho); por isso não funciona com Supabase local.
- **Mídia**: imagem 4:5 (`gemini-nano-banana-3`) e vídeo 9:16 de 8 s (`gemini-omni-1.2-flash`), com o rótulo de IA do Instagram; ou foto/vídeo da clínica (vídeo até 50 MB). O gasto estimado é anotado antes de gerar e respeita o teto mensal; se o Google recusar o pedido (chave, pagamento, cota), a anotação volta a zero. Geração que falha nunca é repetida sozinha. O vídeo só é visto pelo revisor se houver chave do Gemini e tiver até 14 MB.
- **Privacidade**: os agentes recebem só nome, área e cidade da clínica, serviços, profissionais e os posts; nunca clientes, conversas ou agenda.
- Roda em ciclo próprio a cada 20 s, para não atrasar WhatsApp e lembretes. Não faz: stories, resposta a comentários e directs, anúncios pagos.

## Widget do iPhone

Em **Configurações → Widget do iPhone** (admin): gera um script para o app gratuito Scriptable e o envia pelo WhatsApp aos números de aviso. O widget lê `widget_resumo` (migration 0029) direto do Supabase com um código por clínica, somente leitura: primeiro nome, tratamento e horário dos pedidos esperando a equipe e dos cancelamentos dos últimos 3 dias. Funciona fora da rede da clínica. Trocar o código corta o acesso de todos os aparelhos.

## Google Agenda (Fase 6b)

Em **Configurações → Google Agenda** (admin): conecta uma conta Google, liga cada profissional a uma agenda e acompanha a sincronização. Pendências ficam em **Agenda → Google Agenda**.

- O administrador cria o aplicativo no Google (passo a passo na própria tela) e cola o ID e a chave secreta, que são testados e guardados cifrados em `google_app` (migration 0028). Sem nada na tela, valem `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` do servidor. URI de redirecionamento: `<NEXT_PUBLIC_APP_URL>/api/google/callback`. Com `http://localhost:3000`, conecte no próprio computador onde o sistema roda.
- **Sistema → Google**: fila no banco; o evento usa o id do agendamento (envio idempotente) e leva só "Serviço — primeiro nome".
- **Google → sistema**: leitura incremental (syncToken; 410 refaz do zero). Mudar o início de um evento do sistema remarca a consulta pelas regras da agenda (se não puder, vira pendência). Apagar o evento **não cancela** a consulta (vira pendência). Eventos de fora bloqueiam o horário; se trouxerem telefone/e-mail viram pendência para criar o agendamento.
- Limites: sem notificação em tempo real (`events.watch` exige HTTPS público; a reconciliação é a cada ~5 min), eventos recorrentes são ignorados, uma conta Google por clínica, apps em modo "Teste" perdem o acesso a cada 7 dias (a tela pede para reconectar).

## Segurança e LGPD (o que a Fase 1 já entrega)

- RLS em todas as tabelas; FKs compostas `(id, clinica_id)` impedem referência entre clínicas; `anon` sem acesso a nada.
- CPF e notas internas **cifrados na aplicação** (AES-256-GCM, chave só no servidor); CPF com HMAC para busca/unicidade.
- Consentimentos append-only com data/hora, versão do termo, canal e quem registrou; opt-out de marketing.
- `logs_auditoria` imutável (triggers): quem alterou o quê, aberturas de ficha (`LEITURA`), exportações e exclusões LGPD. **Sem dados pessoais do cliente**: para `clientes` o log guarda só *quais* campos pessoais mudaram, nunca os valores — assim a anonimização não deixa cópias no log.
- Direitos do titular: exportação JSON (`/clientes/{id}/exportar`) e anonimização (só admin).
- Cabeçalhos de segurança; limite de tentativas em login/recuperação; mensagem de recuperação sem enumeração de usuários; `service_role` isolada em `src/lib/supabase/admin.ts` (`server-only`).

## Solução de problemas

- Vitest com "failed to find the runner": limpe o cache (`rm -rf node_modules/.vite node_modules/.vitest-cache`) e rode os arquivos separadamente (`npx vitest run tests/unit/arquivo.test.ts`); o problema é intermitente neste ambiente Windows.

## Limitações conhecidas

- **Nunca executado contra serviços reais:** WhatsApp pareado, Claude, Google e as migrations 0014–0019 no seu Supabase. As regras de banco foram testadas no PGlite; os clientes externos, com respostas simuladas.
- A Fase 5 (Asaas/financeiro) não foi construída. `{link_pagamento}` nos lembretes sai vazio.
- Conversas: sem gravação de áudio pelo navegador, vídeo, figurinhas, enquetes, grupos nem chamadas; a tela mostra as 60 conversas e as 100 mensagens mais recentes.
- Nada foi executado contra um Supabase real nesta etapa (só PGlite e build). Login, convite por e-mail e as consultas via PostgREST (ex.: joins `cliente_tags(tags(...))`) precisam de um teste de fumaça no seu projeto.
- Agenda: a tela (arrastar-e-soltar, layout responsivo, joins do PostgREST como `clientes(nome)`) só foi validada por tipos/build e smoke de rotas; as regras de negócio foram validadas no PGlite. Falta um teste manual no seu Supabase.
- O limitador de tentativas é em memória (fraco em serverless); o Supabase Auth aplica seus próprios limites.
- Tipos do banco ainda são escritos à mão: após aplicar as migrations, rode `npx supabase gen types typescript --linked > src/types/database.ts` e passe o `Database` aos clientes.
- Sem Docker/Supabase CLI no ambiente de desenvolvimento original, `supabase/config.toml` não foi gerado (`npx supabase init` cria).
