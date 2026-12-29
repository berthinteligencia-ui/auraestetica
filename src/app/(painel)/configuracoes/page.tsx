import Link from "next/link";
import { Bot, Building2, CalendarClock, Camera, BellRing, MessageCircle, Smartphone, Tags, Users, CalendarSync } from "lucide-react";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";

export const metadata = { title: "Configurações" };

const ITENS = [
  { href: "/configuracoes/clinica", titulo: "Dados da clínica", texto: "Nome, endereço, contatos e fuso horário.", Icone: Building2 },
  { href: "/configuracoes/agenda", titulo: "Regras da agenda", texto: "Antecedência, remarcações, intervalo dos horários e prazo do sinal.", Icone: CalendarClock },
  { href: "/configuracoes/lembretes", titulo: "Lembretes automáticos", texto: "Quando avisar, modelos de mensagem e horário silencioso.", Icone: BellRing },
  { href: "/configuracoes/google", titulo: "Google Agenda", texto: "Espelhe a agenda dos profissionais no Google e traga remarcações de volta.", Icone: CalendarSync },
  { href: "/configuracoes/tags", titulo: "Tags de clientes", texto: "Etiquetas para organizar clientes e segmentar campanhas.", Icone: Tags },
  { href: "/configuracoes/whatsapp", titulo: "WhatsApp", texto: "Conecte o número da clínica direto ao sistema por QR code.", Icone: MessageCircle },
  { href: "/configuracoes/instagram", titulo: "Instagram", texto: "Conecte a conta da clínica para publicar posts e ver os resultados.", Icone: Camera },
  { href: "/configuracoes/widget", titulo: "Widget do iPhone", texto: "Baixe e veja no celular os pedidos esperando a equipe e os cancelamentos.", Icone: Smartphone },
  { href: "/configuracoes/agente", titulo: "Assistente de IA", texto: "O que ele sabe, o que pode fazer e quando responde.", Icone: Bot },
  { href: "/configuracoes/usuarios", titulo: "Usuários e perfis", texto: "Convide a equipe e defina o perfil de cada pessoa.", Icone: Users },
];

export default async function ConfiguracoesPage() {
  await exigirPerfil(PODE_ADMINISTRAR);
  return (
    <>
      <CabecalhoPagina titulo="Configurações" descricao="Dados da clínica, equipe, agenda, WhatsApp, Instagram e assistente." />
      <div className="grid gap-4 sm:grid-cols-2">
        {ITENS.map(({ href, titulo, texto, Icone }) => (
          <Link key={href} href={href}>
            <Card className="transition-colors hover:bg-muted/50">
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Icone className="size-4" /> {titulo}</CardTitle>
                <CardDescription>{texto}</CardDescription>
              </CardHeader>
              <CardContent />
            </Card>
          </Link>
        ))}
      </div>
    </>
  );
}
