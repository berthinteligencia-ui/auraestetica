import "server-only";
import sharp, { type OverlayOptions } from "sharp";
import type { Slide } from "./tipos";

/** Páginas do carrossel. O texto é desenhado aqui, e não pela IA, para nunca sair com letra errada. */
const L = 1080;
const A = 1350; // 4:5
const MARGEM = 96;
const FONTE = "Segoe UI, Arial, Noto Sans, DejaVu Sans, sans-serif";
const VERDE = "#003E30";
const CREME = "#FBF9F6";
const GRAFITE = "#2E312E";
/** altura da foto nas páginas internas; o texto fica embaixo */
const FAIXA = 620;

type Bloco = { imagem: Buffer; altura: number };
const limpar = (s: string) => s.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Começa no tamanho pedido e diminui até caber na altura. */
async function escrever(texto: string, o: { tamanho: number; cor: string; altura: number; largura?: number; negrito?: boolean }): Promise<Bloco | null> {
  const t = limpar(texto);
  if (!t) return null;
  for (let tamanho = o.tamanho; ; tamanho = Math.round(tamanho * 0.9)) {
    const { data, info } = await sharp({
      text: { text: `<span foreground="${o.cor}"${o.negrito ? ' weight="bold"' : ""}>${t}</span>`, font: `${FONTE} ${tamanho}`, width: o.largura ?? L - 2 * MARGEM, dpi: 72, rgba: true, wrap: "word-char", spacing: Math.round(tamanho * (o.negrito ? 0.02 : 0.18)) },
    }).png().toBuffer({ resolveWithObject: true });
    if ((info.height <= o.altura && info.width <= L - MARGEM) || tamanho <= 20) return { imagem: data, altura: info.height };
  }
}
const por = (b: Bloco | null, top: number, left = MARGEM): OverlayOptions[] => (b ? [{ input: b.imagem, top: Math.round(top), left }] : []);

export async function desenharPagina(s: Slide, i: number, total: number, o: { foto?: Buffer | null; rodape: string }): Promise<Buffer> {
  const capa = i === 0;
  const escura = capa || i === total - 1;
  const faixa = !capa && o.foto ? FAIXA : 0;
  const vao = faixa ? 46 : 56;
  const claro = "#FFFFFF";
  const [titulo, texto, rodape, numero] = await Promise.all([
    escrever(s.titulo, { tamanho: capa ? 92 : faixa ? 60 : 68, cor: escura ? claro : VERDE, altura: capa ? 520 : faixa ? 200 : 380, negrito: true }),
    escrever(s.texto, { tamanho: capa || faixa ? 42 : 46, cor: escura ? "#E3EFEA" : GRAFITE, altura: capa ? 180 : faixa ? 250 : 620 }),
    escrever(o.rodape, { tamanho: 28, cor: escura ? "#CFE5DC" : "#5E655F", altura: 40, largura: 700 }),
    escrever(capa ? "Arraste para o lado" : `${i + 1} de ${total}`, { tamanho: 28, cor: escura ? "#CFE5DC" : "#5E655F", altura: 40, largura: 300 }),
  ]);
  const bloco = (titulo?.altura ?? 0) + (texto ? vao + texto.altura : 0);
  const topo = capa ? A - 170 - bloco : faixa ? faixa + 96 : Math.max(190, (A - bloco) / 2 - 30);
  const larguraNumero = numero ? ((await sharp(numero.imagem).metadata()).width ?? 0) : 0;
  const base = capa && o.foto ? sharp(o.foto).resize(L, A, { fit: "cover" }) : sharp({ create: { width: L, height: A, channels: 3, background: escura ? VERDE : CREME } });
  const sombra = Buffer.from(`<svg width="${L}" height="${A}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0.2" stop-color="#001A14" stop-opacity="0"/><stop offset="0.62" stop-color="#001A14" stop-opacity="0.78"/><stop offset="1" stop-color="#001A14" stop-opacity="0.94"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`);
  const traco = Buffer.from(`<svg width="96" height="10"><rect width="96" height="10" rx="5" fill="${escura ? "#9AD2BD" : VERDE}"/></svg>`);
  const foto = faixa ? await sharp(o.foto!).resize(L, faixa, { fit: "cover" }).toBuffer() : null;
  return base
    .composite([
      ...(capa && o.foto ? [{ input: sombra, top: 0, left: 0 }] : []),
      ...(foto ? [{ input: foto, top: 0, left: 0 }] : []),
      { input: traco, top: Math.round(topo) - 48, left: MARGEM },
      ...por(titulo, topo),
      ...por(texto, topo + (titulo?.altura ?? 0) + vao),
      ...por(rodape, A - 96),
      ...por(numero, A - 96, L - MARGEM - larguraNumero),
    ])
    .flatten({ background: claro }).toColourspace("srgb").jpeg({ quality: 90 }).toBuffer();
}

export const desenharCarrossel = async (slides: Slide[], o: { fotos: (Buffer | null)[]; rodape: string }): Promise<Buffer[]> => {
  const r: Buffer[] = [];
  for (const [i, s] of slides.entries()) r.push(await desenharPagina(s, i, slides.length, { foto: o.fotos[i], rodape: o.rodape }));
  return r;
};

/** Duas fotos da clínica lado a lado, inteiras e sem nenhum retoque. */
export async function montarAntesDepois(antes: Buffer, depois: Buffer): Promise<Buffer> {
  const [vao, topo] = [12, 120];
  const l = (L - vao) / 2;
  const lado = async (foto: Buffer, rotulo: string, left: number): Promise<OverlayOptions[]> => {
    const [f, t] = await Promise.all([
      sharp(foto, { limitInputPixels: 100_000_000 }).rotate().resize(l, A - topo, { fit: "contain", background: CREME }).flatten({ background: CREME }).toBuffer(),
      escrever(rotulo, { tamanho: 48, cor: "#FFFFFF", altura: 70, largura: l - 40, negrito: true }),
    ]);
    return [{ input: f, top: topo, left }, ...por(t, 38, left + 32)];
  };
  return sharp({ create: { width: L, height: A, channels: 3, background: VERDE } })
    .composite([...(await lado(antes, "Antes", 0)), ...(await lado(depois, "Depois", l + vao))])
    .toColourspace("srgb").jpeg({ quality: 90 }).toBuffer();
}

/** Todas as páginas em uma imagem só, para o revisor olhar de uma vez. */
export async function folhaDeContato(paginas: Buffer[]): Promise<Buffer> {
  const [w, h, colunas] = [540, 675, Math.min(4, paginas.length)];
  const mini = await Promise.all(paginas.map((p) => sharp(p).resize(w, h).toBuffer()));
  return sharp({ create: { width: colunas * w, height: Math.ceil(paginas.length / colunas) * h, channels: 3, background: "#888888" } })
    .composite(mini.map((input, i) => ({ input, left: (i % colunas) * w, top: Math.floor(i / colunas) * h })))
    .jpeg({ quality: 82 }).toBuffer();
}
