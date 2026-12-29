import Image from "next/image";
import { Bot, QrCode, Sparkles, Store } from "lucide-react";

const DESTAQUES = [
  {
    icone: Bot,
    corIcone: "text-primary",
    titulo: "Agente de IA",
    descricao: "Responde, confirma e remarca horários automaticamente no WhatsApp.",
  },
  {
    icone: QrCode,
    corIcone: "text-primary",
    titulo: "Pix e Cartão",
    descricao: "Gera links de pagamento e dá baixa automática no financeiro.",
  },
  {
    icone: Store,
    corIcone: "text-terracotta",
    titulo: "Multi-clínicas",
    descricao: "Controle várias unidades, profissionais e salas em um único painel.",
  },
] as const;

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-dvh grid grid-cols-1 lg:grid-cols-12 bg-background p-4 lg:p-6 gap-6 items-stretch">
      {/* Coluna Esquerda: Acesso */}
      <section className="lg:col-span-5 flex flex-col justify-between bg-card rounded-3xl p-6 sm:p-8 lg:p-10 ring-1 ring-border/70">
        {/* Marca */}
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <Sparkles className="size-5" aria-hidden="true" />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-heading text-xl font-semibold tracking-tight text-foreground">Aura</span>
              <span className="rounded-full bg-surface-variant px-2 py-0.5 text-xs font-medium text-muted-foreground">
                SaaS
              </span>
            </div>
          </div>

          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full bg-success-container px-3 py-1 text-xs font-medium text-on-success-container shrink-0"
          >
            <span className="size-2 rounded-full bg-success" aria-hidden="true" />
            IA 24h online
          </span>
        </header>

        {/* Bloco Central */}
        <div className="mx-auto w-full max-w-md py-8">{children}</div>

        {/* Rodapé */}
        <footer className="flex items-center justify-between gap-3 border-t border-border pt-4 text-xs text-muted-foreground">
          <span>Plataforma multi-clínicas · LGPD</span>
          <span className="font-medium text-primary">Ambiente seguro</span>
        </footer>
      </section>

      {/* Coluna Direita: Imagem Editorial e Destaques */}
      <section
        aria-label="Destaques da plataforma"
        className="relative hidden lg:flex lg:col-span-7 rounded-3xl overflow-hidden min-h-[560px] flex-col justify-end"
      >
        <Image
          src="/images/login-estetica.jpg"
          alt="Mulher serena em clínica de estética iluminada com acabamento em pedra natural e folhagens"
          fill
          priority
          sizes="(min-width: 1024px) 58vw, 100vw"
          className="object-cover object-center"
        />
        <div
          className="absolute inset-0 bg-gradient-to-t from-[#30312F]/95 via-[#30312F]/55 to-transparent"
          aria-hidden="true"
        />

        <div className="relative z-10 p-10 flex flex-col gap-6">
          <div className="flex flex-col gap-3 max-w-xl">
            <span className="inline-flex items-center gap-1.5 self-start rounded-full bg-primary-hover px-3.5 py-1 text-xs font-medium text-[#91C9B5]">
              <Sparkles className="size-3.5" aria-hidden="true" />
              Gestão inteligente para clínicas de estética
            </span>
            <h2 className="font-heading text-4xl font-bold leading-[1.15] tracking-tight text-[#F2F0ED] text-balance">
              Sua recepção no WhatsApp funcionando 24 horas por dia.
            </h2>
            <p className="text-[15px] leading-relaxed text-[#F2F0ED]/90 text-pretty">
              Agende procedimentos por sala, envie cobranças Pix na hora e acompanhe cada paciente no CRM sem planilhas.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-4 items-stretch">
            {DESTAQUES.map(({ icone: Icone, corIcone, titulo, descricao }) => (
              <article
                key={titulo}
                className="bg-card/95 backdrop-blur-xs rounded-2xl p-4 flex flex-col gap-1.5 h-full"
              >
                <div className={`flex items-center gap-2 ${corIcone}`}>
                  <Icone className="size-4 shrink-0" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-foreground">{titulo}</h3>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{descricao}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
