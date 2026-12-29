# Design System: Aura Clínica SaaS
**Project ID:** `6659017845303400869`

## 1. Visual Theme & Atmosphere
Minimalismo tonal orgânico, sereno e operacional para SaaS de clínicas com agente de IA no WhatsApp, agenda por salas, CRM e pagamentos brasileiros. Superfícies em camadas suaves substituem bordas pesadas, combinando cantos arredondados acolhedores (`16px` em cartões) e pílulas (`9999px`) para navegação e status.

## 2. Color Palette & Roles
- **Marfim Suave (`#FBF9F6`):** Fundo principal do aplicativo (`--background`).
- **Branco Puro (`#FFFFFF`):** Superfície dos cartões e barra lateral (`--card`, `--sidebar`).
- **Marfim Tonal (`#F5F3F0` / `#EFEEEB`):** Campos de formulário, blocos internos e hovers (`--surface-low`, `--surface-container`).
- **Verde-Sálvia Profundo (`#003E30` / hover `#1E5646`):** Cor primária para botões principais, item ativo do menu e presença do agente de IA (`--primary`, `--primary-hover`).
- **Terracota Quente (`#9B4429` / container `#FCEAD2`):** Acentos operacionais, destaques de cobrança Pix e avisos futuros (`--terracotta`).
- **Esmeralda de Sucesso (`#13734E` / container `#D8F5E7`):** Confirmações, status online e pagamentos liquidados (`--success`).
- **Âmbar de Atenção (`#9A5B13` / container `#FCEAD2`):** Aguardando confirmação (`--warning`).
- **Vermelho Clínico (`#BA1A1A`):** Erros e faltas/cancelamentos (`--destructive`).

## 3. Typography Rules
- **Títulos e KPIs (`Red Hat Display`):** Pesos `500`, `600` e `700` com tracking levemente fechado (`--font-heading`).
- **Interface e textos (`Commissioner`):** Pesos `400` a `700` para leitura rápida (`--font-sans`).
- **Horários, códigos e valores (`Source Code Pro`):** Monoespaçada com `tabular-nums` (`--font-mono`).

## 4. Component Stylings
- **Buttons:** Cantos arredondados (`12px`), transição suave de `150ms`, altura padrão `36px` e `44px` para chamadas principais.
- **Cards/Containers:** Cantos de `16px` (`rounded-2xl`), fundo branco sobre marfim suave com contorno sutil (`ring-1 ring-border/80`).
- **Inputs/Forms:** Fundo tonal suave (`#F5F3F0`), borda discreta (`#BFC9C3`), foco em verde-sálvia (`#003E30`).
- **Tabs & Nav Pills:** Contêiner em pílula (`#F5F3F0`) com aba/item ativo preenchido em verde-sálvia (`#003E30`) e texto branco.

## 5. Layout Principles
- **Painel:** Menu lateral fixo (`256px`) no desktop com gaveta responsiva no celular, e área principal centralizada até `1360px`.
- **Login e Acesso:** Tela dividida em 2 colunas no desktop (`5` colunas para formulário com mostrar/ocultar senha; `7` colunas com fotografia editorial e 3 cartões de destaque).
