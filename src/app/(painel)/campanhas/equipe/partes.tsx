"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ROTULO_STATUS, type StatusPost } from "@/modules/marketing/tipos";

/** Enquanto a equipe trabalha, a tela se atualiza sozinha. */
export function Atualizar({ ativo }: { ativo: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!ativo) return;
    const t = setInterval(() => document.visibilityState === "visible" && router.refresh(), 6000);
    return () => clearInterval(t);
  }, [ativo, router]);
  return null;
}

export function SeloStatus({ status, interno }: { status: StatusPost; interno?: boolean }) {
  if (interno && status === "aprovacao") return <Badge variant="secondary">Acervo interno</Badge>;
  return <Badge variant={status === "falhou" ? "destructive" : status === "aprovacao" || status === "publicado" ? "default" : "secondary"}>{ROTULO_STATUS[status]}</Badge>;
}

export function Midia({ url, mime, alt, className }: { url?: string; mime: string | null; alt: string; className?: string }) {
  if (!url) return <div className={`flex items-center justify-center bg-surface-container p-4 text-center text-xs text-muted-foreground ${className ?? ""}`}>Sem foto ou vídeo ainda</div>;
  if (mime?.startsWith("video/")) return <video src={url} controls playsInline preload="metadata" aria-label={alt} className={`bg-black object-contain ${className ?? ""}`} />;
  // endereço assinado e temporário: o otimizador de imagens do Next não se aplica
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={alt} className={`object-cover ${className ?? ""}`} />;
}

/** Baixa o que a equipe criou. No carrossel, todas as páginas em sequência, já numeradas. */
export function Baixar({ id, total, video, avulsas }: { id: string; total: number; video?: boolean; avulsas?: boolean }) {
  const [baixando, setBaixando] = useState(false);
  if (!total) return null;
  const endereco = (n: number) => `/campanhas/equipe/${id}/baixar?pagina=${n}`;
  if (total === 1) return <a href={endereco(1)} download className={buttonVariants({ variant: "outline", size: "sm" })}><Download /> Baixar {video ? "vídeo" : "imagem"}</a>;
  const todas = async () => {
    setBaixando(true);
    for (let n = 1; n <= total; n++) {
      const a = document.createElement("a");
      a.href = endereco(n);
      a.download = "";
      document.body.append(a);
      a.click();
      a.remove();
      await new Promise((r) => setTimeout(r, 700)); // o navegador ignora cliques colados
    }
    setBaixando(false);
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" disabled={baixando} onClick={() => void todas()}>{baixando ? <Loader2 className="animate-spin" /> : <Download />} Baixar as {total} páginas</Button>
      {avulsas && Array.from({ length: total }, (_, i) => <a key={i} href={endereco(i + 1)} download aria-label={`Baixar página ${i + 1}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>{i + 1}</a>)}
      {avulsas && <p className="w-full text-xs text-muted-foreground">Se o navegador perguntar, permita baixar vários arquivos.</p>}
    </div>
  );
}
