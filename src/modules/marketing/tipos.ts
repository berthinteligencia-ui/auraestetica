/** Regras e rótulos da equipe de marketing (sem I/O: também usado no navegador). */
export const AGENTES = ["estrategista", "redator", "diretor", "revisor", "publicador", "analista"] as const;
export type Agente = (typeof AGENTES)[number];
export const DADOS_AGENTE: Record<Agente, { nome: string; papel: string }> = {
  estrategista: { nome: "Estrategista", papel: "Escolhe os temas, os formatos e os melhores dias da semana." },
  redator: { nome: "Redator", papel: "Escreve o gancho, a legenda e as hashtags." },
  diretor: { nome: "Diretor de arte e vídeo", papel: "Cria a imagem, o vídeo ou o carrossel de cada post." },
  revisor: { nome: "Revisor", papel: "Confere o português, a mídia e as regras de publicidade em saúde." },
  publicador: { nome: "Publicador", papel: "Publica no Instagram na hora marcada, só o que foi aprovado." },
  analista: { nome: "Analista", papel: "Lê os resultados e diz o que repetir e o que mudar." },
};

export const FORMATOS = ["imagem", "carrossel", "reel"] as const;
export type AgenteConversa = Exclude<Agente, "publicador">;
/** O publicador só executa: não há o que conversar com ele. */
export const AGENTES_CONVERSA = AGENTES.filter((a): a is AgenteConversa => a !== "publicador");
export type Formato = (typeof FORMATOS)[number];
export const ROTULO_FORMATO: Record<Formato, string> = { imagem: "Imagem", carrossel: "Carrossel (várias páginas)", reel: "Reel (vídeo)" };
export type StatusPost = "redacao" | "midia" | "revisao" | "aprovacao" | "agendado" | "publicando" | "publicado" | "falhou" | "descartado";
export const ROTULO_STATUS: Record<StatusPost, string> = {
  redacao: "Escrevendo", midia: "Criando a mídia", revisao: "Em revisão", aprovacao: "Esperando você", agendado: "Agendado",
  publicando: "Publicando", publicado: "Publicado", falhou: "Precisa de atenção", descartado: "Descartado",
};
export const EM_PRODUCAO: readonly StatusPost[] = ["redacao", "midia", "revisao", "publicando"];
export const EDITAVEL: readonly StatusPost[] = ["aprovacao", "agendado", "falhou"];

/** O que um agente sugere na conversa. Só vira post quando a pessoa clica. */
export type Proposta = { tema: string; formato: Formato; instrucao: string; usar_foto?: boolean; interno?: boolean; montagem?: boolean };
/** Marca gravada no objetivo do post: fica no acervo da clínica e não pode ser publicado pelo sistema. */
export const OBJETIVO_INTERNO = "Acervo interno da clínica: não publicar";
export const ehInterno = (p: { objetivo?: string | null }): boolean => p.objetivo === OBJETIVO_INTERNO;
export const NAO_PUBLICA_INTERNO = "Este material é do acervo interno e não pode ser publicado.";
/** Página do carrossel. "caminho" só existe depois de desenhada. */
/**
 * caminho = página desenhada. foto = foto de IA das páginas internas (a da capa fica em foto_capa).
 * pedir_foto e pedido_foto só existem enquanto a equipe trabalha; falha_foto diz por que a última tentativa não saiu.
 */
export type Slide = { titulo: string; texto: string; caminho?: string; foto?: string; pedir_foto?: boolean; pedido_foto?: string; falha_foto?: string };
export type Parecer = { aprovado: boolean; problemas: string[]; viuMidia: boolean };
export type Metricas = Partial<Record<"views" | "reach" | "likes" | "comments" | "saved" | "shares" | "ig_reels_avg_watch_time", number>>;
export type Analise = { resumo: string; funcionou: string[]; melhorar: string[]; proximos: string[] };

export type Post = {
  id: string; clinica_id: string; status: StatusPost; formato: Formato; tema: string; objetivo: string; angulo: string; instrucao: string | null;
  legenda: string; hashtags: string[]; texto_alt: string; midia_propria: boolean; midia_caminho: string | null; midia_mime: string | null; midia_ia: boolean; slides?: Slide[]; foto_capa?: string | null;
  parecer: Parecer | null; refacoes: number; versao: number; publicar_em: string | null; aprovado_em: string | null; sem_identificacao?: boolean; texto_final: string | null;
  container_id: string | null; publicando_desde: string | null; publish_enviado_em: string | null; permalink: string | null; publicado_em: string | null;
  metricas: Metricas | null; metricas_em: string | null; erro: string | null; tentativas: number; created_at: string;
};
export type ConfigMarketing = {
  automatico: boolean; publico: string; tom: string; objetivos: string; evitar: string; assinatura: string; posts_semana: number; gerar_midia: boolean; limite_mensal_usd: number;
};

export const MAX_TEXTO = 2200;
export const SEGUNDOS_VIDEO = 8;
/** preço de tabela do Google (dez/2026): imagem 2K (no carrossel, só a foto da capa) e 8 s de vídeo em 720p */
export const CUSTO_USD: Record<Formato, number> = { imagem: 0.06, carrossel: 0.06, reel: 0.6 };
export const custo = (f: Formato, quantos = 1) => `US$ ${(CUSTO_USD[f] * quantos).toFixed(2).replace(".", ",")}`;
export const MAX_TITULO_PAGINA = 90;
export const MAX_TEXTO_PAGINA = 300;
/** Tudo o que o post guarda no armazenamento, sem repetir (a capa do carrossel também é a página 1). */
export const arquivosDoPost = (p: { midia_caminho?: string | null; foto_capa?: string | null; slides?: Slide[] | null } | null | undefined): string[] =>
  [...new Set([p?.midia_caminho, p?.foto_capa, ...(p?.slides ?? []).flatMap((s) => [s.caminho, s.foto])].filter((x): x is string => Boolean(x)))];
/** O que a pessoa publica, na ordem: as páginas do carrossel ou o arquivo único. */
export const arquivosParaBaixar = (p: Pick<Post, "formato" | "midia_caminho" | "slides">): string[] =>
  p.formato === "carrossel" ? (p.slides ?? []).flatMap((s) => (s.caminho ? [s.caminho] : [])) : p.midia_caminho ? [p.midia_caminho] : [];
export const CONFIG_PADRAO: ConfigMarketing = { automatico: false, publico: "", tom: "", objetivos: "", evitar: "", assinatura: "", posts_semana: 3, gerar_midia: true, limite_mensal_usd: 10 };
export const MAX_IMAGENS_CONVERSA = 3;
export const MAX_IMAGEM_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

/** Aceita "#a #b", "a, b" ou lista; tira repetidas e o que o Instagram não reconhece. */
export function normalizarHashtags(entrada: string | string[], max = 30): string[] {
  const partes = (Array.isArray(entrada) ? entrada : [entrada]).flatMap((x) => x.split(/[\s,;#]+/));
  const vistas = new Map<string, string>();
  for (const p of partes) {
    const t = p.replace(/[^\p{L}\p{N}_]/gu, "");
    if (t && !/^\d+$/.test(t) && !vistas.has(t.toLowerCase())) vistas.set(t.toLowerCase(), `#${t}`);
  }
  return [...vistas.values()].slice(0, max);
}

/** Igual ao que marketing_aprovar monta no banco. */
export const montarTexto = (legenda: string, assinatura: string, hashtags: string[]) => [legenda.trim(), assinatura.trim(), hashtags.join(" ")].filter(Boolean).join("\n\n");

/** O que impede o Instagram de aceitar o texto (null = tudo certo). */
export function problemaNoTexto(texto: string): string | null {
  if ([...texto].length > MAX_TEXTO) return `O texto ficou com ${[...texto].length} caracteres, contando identificação e hashtags. O limite do Instagram é 2.200.`;
  if ((texto.match(/#[\p{L}\p{N}_]+/gu) ?? []).length > 30) return "O Instagram aceita no máximo 30 hashtags.";
  if ((texto.match(/(^|[^\p{L}\p{N}_.])@[\w.]+/gu) ?? []).length > 20) return "O Instagram aceita no máximo 20 menções.";
  return null;
}

/** Reconhece pelo conteúdo, não pelo nome. */
export function reconhecerMidia(b: Uint8Array): "imagem" | "video/mp4" | "video/quicktime" | null {
  const ascii = (de: number, ate: number) => String.fromCharCode(...b.subarray(de, ate));
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "imagem";
  if (ascii(1, 4) === "PNG" || (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP")) return "imagem";
  if (ascii(4, 8) !== "ftyp") return null;
  const marca = ascii(8, 12);
  if (marca === "qt  ") return "video/quicktime";
  return /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)$/.test(marca) ? "video/mp4" : null; // HEIC, M4A etc. não passam
}
