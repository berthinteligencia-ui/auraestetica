import "server-only";
import { decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { localParaDate, partesLocais, somarDias } from "@/modules/agenda/tempo";
import { iaDaClinica, lerChave } from "@/modules/agente/dados";
import { DADOS_PROVEDOR, ErroIa, type Ia } from "@/modules/agente/ia";
import type { Anexo } from "@/modules/agente/provedores/tipos";
import { analisar, dirigir, escrever, escreverCarrossel, fotografar, planejar, revisar, type Contexto } from "./agentes";
import { apagar, baixar, enderecoDeLeitura, guardar } from "./armazenamento";
import { anotar, lerInstagram, marcarErroInstagram, montarContexto, salvarInstagram, type AcessoInstagram } from "./dados";
import { desenharCarrossel, folhaDeContato } from "./desenhar";
import { gerarMidia, normalizarImagem } from "./gerar-midia";
import { acharPublicado, criarContainer, ErroInstagram, lerMetricas, linkDaMidia, publicarContainer, renovarToken, situacaoContainer } from "./instagram";
import { arquivosDoPost, CUSTO_USD, ehInterno, NAO_PUBLICA_INTERNO, normalizarHashtags, type Agente, type Metricas, type Parecer, type Post, type Slide } from "./tipos";

type Trabalho = { tipo: string; id: string; clinica: string; reserva: string };
type Pedido = { id: string; tipo: "plano" | "analise"; tema: string; quantidade: number; tentativas: number };

const POR_RODADA = 12;
const MIN = 60_000;
/** acima disso o vídeo não cabe em um pedido para a IA */
const MAX_VIDEO_REVISAO = 14 * 1024 * 1024;
const daqui = (ms: number) => new Date(Date.now() + ms).toISOString();
const LIVRE = { reserva: null, reservado_ate: null };

/** Erro que não adianta repetir: precisa de uma pessoa. */
class Parar extends Error {}

/** Só grava se a reserva ainda é nossa (a pessoa pode ter descartado ou refeito no meio). */
async function gravar(t: Trabalho, campos: Record<string, unknown>, tabela: "marketing_posts" | "marketing_pedidos" = "marketing_posts"): Promise<boolean> {
  const { data, error } = await criarClienteAdmin().from(tabela).update(campos).eq("id", t.id).eq("reserva", t.reserva).select("id");
  if (error) throw new Error(error.message);
  return Boolean(data?.length);
}

async function exigirIa(clinicaId: string): Promise<Ia> {
  const ia = await iaDaClinica(clinicaId);
  if (!ia) throw new Parar("Falta a chave da IA. Cadastre em Configurações > Assistente de IA.");
  return ia;
}

// ---------------------------------------------------------------- agentes

async function fazerPlano(t: Trabalho, p: Pedido) {
  const ia = await exigirIa(t.clinica);
  const ctx = await montarContexto(t.clinica);
  const hoje = partesLocais(new Date(), ctx.fuso).data;
  const { posts } = await planejar(ia, ctx, { quantidade: p.quantidade, tema: p.tema, hoje, reel: ctx.config.gerar_midia });
  const linhas = posts.slice(0, p.quantidade).map((x, i) => {
    // data fora da semana pedida: usa o próximo dia livre
    const dia = x.data > hoje && x.data <= somarDias(hoje, 14) ? x.data : somarDias(hoje, i + 1);
    return { clinica_id: t.clinica, tema: x.tema, formato: x.formato, objetivo: x.objetivo, angulo: x.angulo, publicar_em: localParaDate(dia, x.hora, ctx.fuso).toISOString() };
  });
  if (!(await gravar(t, { status: "feito", resultado: { posts: linhas.length }, erro: null, ...LIVRE }, "marketing_pedidos"))) return;
  const { error } = await criarClienteAdmin().from("marketing_posts").insert(linhas);
  if (error) {
    await criarClienteAdmin().from("marketing_pedidos").update({ status: "falhou", erro: "Não foi possível gravar os posts planejados. Peça de novo." }).eq("id", t.id);
    throw new Error(error.message);
  }
  await anotar(t.clinica, "estrategista", `Planejou ${linhas.length} post(s): ${linhas.map((l) => l.tema).join("; ")}`);
}

async function fazerAnalise(t: Trabalho) {
  const { data, error } = await criarClienteAdmin().from("marketing_posts").select("tema, formato, publicado_em, metricas").eq("clinica_id", t.clinica).eq("status", "publicado").not("metricas", "is", null).order("publicado_em", { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  const posts = ((data ?? []) as { tema: string; formato: string; publicado_em: string; metricas: Metricas }[]).map((x) => ({ ...x, horas: Math.round((Date.now() - Date.parse(x.publicado_em)) / 3_600_000) }));
  if (!posts.length) throw new Parar("Ainda não há resultados. Eles aparecem algumas horas depois do primeiro post publicado por aqui.");
  const resultado = await analisar(await exigirIa(t.clinica), await montarContexto(t.clinica), posts);
  if (await gravar(t, { status: "feito", resultado, erro: null, ...LIVRE }, "marketing_pedidos")) await anotar(t.clinica, "analista", `Analisou ${posts.length} post(s). ${resultado.resumo}`);
}

/** Reescreve as páginas; a foto da capa, se já houver, é aproveitada (não paga de novo). */
async function fazerTextoCarrossel(t: Trabalho, p: Post) {
  const r = await escreverCarrossel(await exigirIa(t.clinica), await montarContexto(t.clinica), p);
  // as fotos já pagas ficam na mesma posição
  const slides: Slide[] = r.slides.map((s, i) => ({ ...s, ...(p.slides?.[i]?.foto ? { foto: p.slides[i].foto } : {}) }));
  const ficam = arquivosDoPost({ foto_capa: p.foto_capa, slides });
  const campos = { legenda: r.legenda, hashtags: normalizarHashtags(r.hashtags, 5), slides, midia_caminho: null, midia_mime: null, status: "midia", tentativas: 0, erro: null, ...LIVRE };
  if (!(await gravar(t, campos))) return;
  await apagar(arquivosDoPost(p).filter((c) => !ficam.includes(c)));
  await anotar(t.clinica, "redator", `Escreveu as ${r.slides.length} páginas e a legenda de “${p.tema}”`, { post: p.id });
}

async function fazerTexto(t: Trabalho, p: Post) {
  if (p.formato === "carrossel") return fazerTextoCarrossel(t, p);
  const r = await escrever(await exigirIa(t.clinica), await montarContexto(t.clinica), p);
  const campos = { legenda: r.legenda, hashtags: normalizarHashtags(r.hashtags, 5), status: p.midia_propria || p.midia_caminho ? "revisao" : "midia", tentativas: 0, erro: null, ...LIVRE };
  if (await gravar(t, campos)) await anotar(t.clinica, "redator", `Escreveu a legenda de “${p.tema}”`, { post: p.id });
}

/** Gera e guarda um arquivo pago, dentro do teto do mês. null = o teto não deixa. */
async function gerarPago(t: Trabalho, p: Post, chave: string, pedido: string, pagina = 1): Promise<string | null> {
  const video = p.formato === "reel";
  const oQue = video ? "o vídeo" : p.formato === "carrossel" ? (pagina > 1 ? `a foto da página ${pagina}` : "a foto da capa") : "a imagem";
  const { data: gasto, error } = await criarClienteAdmin().rpc("marketing_gastar", { p_clinica: t.clinica, p_post: p.id, p_valor: CUSTO_USD[p.formato], p_texto: `Gerando ${oQue} de “${p.tema}”`.slice(0, 500) });
  if (error) throw new Error(error.message);
  if (gasto === null) return null;
  try {
    const bruto = await gerarMidia(chave, video ? "reel" : "imagem", pedido);
    return await guardar(t.clinica, p.id, video ? "video/mp4" : "image/jpeg", video ? bruto : await normalizarImagem(bruto));
  } catch (e) {
    // recusado antes de gerar (chave, pagamento, cota): o Google não cobra. No resto pode ter cobrado: a anotação fica
    if (e instanceof ErroIa && e.status && e.status >= 400 && e.status < 500) await criarClienteAdmin().from("marketing_atividades").update({ custo_usd: 0, ok: false }).eq("id", gasto);
    if (!(e instanceof ErroIa)) console.error("[marketing] mídia:", e instanceof Error ? e.message.slice(0, 300) : "erro");
    // geração paga nunca é repetida sozinha: quem decide é a pessoa
    throw new Parar(`${e instanceof ErroIa ? e.message : "Não foi possível guardar a mídia gerada."}${p.formato === "carrossel" ? "" : " Envie um arquivo seu ou peça para refazer."}`);
  }
}

async function fazerMidia(t: Trabalho, p: Post) {
  const ctx = await montarContexto(t.clinica);
  if (p.formato === "carrossel") return fazerCarrossel(t, p, ctx);
  const semGerar = async (motivo: string) => {
    if (await gravar(t, { midia_propria: true, status: "revisao", tentativas: 0, erro: null, ...LIVRE })) await anotar(t.clinica, "diretor", `${motivo} Envie uma foto ou vídeo para “${p.tema}”.`, { post: p.id, ok: false });
  };
  if (!ctx.config.gerar_midia) return semGerar("A criação de imagens e vídeos está desligada.");
  const chave = await lerChave(t.clinica, "gemini");
  if (!chave) return semGerar("Falta a chave do Gemini, que cria as imagens e os vídeos.");
  const visual = await dirigir(await exigirIa(t.clinica), ctx, p);
  const caminho = await gerarPago(t, p, chave, visual.pedido_en);
  if (!caminho) return semGerar("O limite de gasto do mês foi atingido.");
  const mime = p.formato === "reel" ? "video/mp4" : "image/jpeg";
  if (!(await gravar(t, { midia_caminho: caminho, midia_mime: mime, midia_ia: true, texto_alt: visual.texto_alternativo, status: "revisao", tentativas: 0, erro: null, ...LIVRE }))) await apagar([caminho]);
}

const FOTOS_POR_VEZ = 3;
const semPedido = ({ titulo, texto, caminho, foto }: Slide): Slide => ({ titulo, texto, ...(caminho ? { caminho } : {}), ...(foto ? { foto } : {}) });

/**
 * Fotos que a pessoa pediu para páginas do carrossel. Cada reserva faz um pedaço (os pedidos, depois até 3 fotos) e
 * devolve o post à fila: nada passa do tempo da reserva, e o que já foi pago fica guardado.
 */
async function fazerFotos(t: Trabalho, p: Post, ctx: Contexto, paginas: Slide[], pedidas: number[]) {
  const falhar = (s: Slide, motivo: string): Slide => ({ ...semPedido(s), falha_foto: motivo.slice(0, 300) });
  const desistir = async (motivo: string) => {
    if (await gravar(t, { slides: paginas.map((s) => (s.pedir_foto ? falhar(s, motivo) : s)), tentativas: 0, erro: null, ...LIVRE })) await anotar(t.clinica, "diretor", `As fotos das páginas de “${p.tema}” não saíram. ${motivo}`, { post: p.id, ok: false });
  };
  if (!ctx.config.gerar_midia) return desistir("A criação de imagens está desligada em Configurar equipe.");
  const chave = await lerChave(t.clinica, "gemini");
  if (!chave) return desistir("Falta a chave do Gemini, que cria as imagens.");

  if (pedidas.some((i) => !paginas[i].pedido_foto)) {
    try {
      const { fotos } = await fotografar(await exigirIa(t.clinica), ctx, p, pedidas.map((i) => i + 1));
      const da = (i: number) => fotos.find((f) => f.pagina === i + 1);
      const slides = paginas.map((s, i) => (!s.pedir_foto ? s : da(i) ? { ...s, pedido_foto: da(i)!.pedido_en } : falhar(s, "O diretor de arte não descreveu esta foto.")));
      await gravar(t, { slides, ...(paginas[0].pedir_foto && da(0) ? { texto_alt: da(0)!.texto_alternativo } : {}), tentativas: 0, erro: null, ...LIVRE });
    } catch (e) {
      if (!(e instanceof Parar) && p.tentativas < 3) throw e; // ainda não gastou nada: pode tentar de novo
      await desistir(e instanceof Parar || e instanceof ErroIa ? e.message : "Falha inesperada no sistema.");
    }
    return;
  }

  const lote = pedidas.slice(0, FOTOS_POR_VEZ);
  // sai da fila ANTES de gerar: se o sistema cair no meio, a foto não é paga duas vezes
  if (!(await gravar(t, { slides: paginas.map((s, i) => (lote.includes(i) ? falhar(s, "A criação foi interrompida.") : s)) }))) return;
  const feitas = await Promise.all(lote.map(async (i): Promise<{ i: number; caminho?: string; motivo: string }> => {
    try {
      const caminho = await gerarPago(t, p, chave, paginas[i].pedido_foto!, i + 1);
      return { i, caminho: caminho ?? undefined, motivo: "O limite de gasto do mês foi atingido." };
    } catch (e) {
      return { i, motivo: e instanceof Parar ? e.message : "Falha inesperada no sistema." };
    }
  }));
  const boas = feitas.filter((f) => f.caminho);
  const slides = paginas.map((s, i) => {
    const f = feitas.find((x) => x.i === i);
    if (f) return !f.caminho ? falhar(s, f.motivo) : i === 0 ? semPedido(s) : { ...semPedido(s), foto: f.caminho };
    return s.pedir_foto && !boas.length ? falhar(s, feitas[0].motivo) : s; // nenhuma saiu: não insiste nas outras
  });
  const capa = boas.find((f) => f.i === 0)?.caminho;
  let guardou = false;
  try {
    guardou = await gravar(t, { slides, ...(capa ? { foto_capa: capa } : {}), ...(boas.length ? { midia_ia: true } : {}), tentativas: 0, erro: null, ...LIVRE });
  } finally {
    if (!guardou) await apagar(boas.map((f) => f.caminho));
  }
  if (!guardou) return;
  await apagar(boas.map((f) => (f.i === 0 ? p.foto_capa : paginas[f.i].foto)));
  const ruins = feitas.filter((f) => !f.caminho);
  if (ruins.length) await anotar(t.clinica, "diretor", `Página(s) ${ruins.map((f) => f.i + 1).join(", ")} de “${p.tema}” sem foto nova. ${ruins[0].motivo}`, { post: p.id, ok: false });
}

/** O carrossel sempre sai: sem foto (falta chave, teto ou falha do gerador), a capa é só texto sobre a cor. */
async function fazerCarrossel(t: Trabalho, p: Post, ctx: Contexto) {
  const paginas = p.slides ?? [];
  if (paginas.length < 2) throw new Parar("Faltam os textos das páginas. Peça para a equipe refazer.");
  const pedidas = paginas.flatMap((s, i) => (s.pedir_foto ? [i] : []));
  if (pedidas.length) return fazerFotos(t, p, ctx, paginas, pedidas);
  let foto = p.foto_capa ?? null;
  const chave = foto || p.midia_propria || !ctx.config.gerar_midia ? null : await lerChave(t.clinica, "gemini");
  if (chave) {
    try {
      const visual = await dirigir(await exigirIa(t.clinica), ctx, p);
      foto = await gerarPago(t, p, chave, visual.pedido_en);
      // guardada antes de desenhar: se o desenho falhar, a nova tentativa não paga outra foto
      if (foto && !(await gravar(t, { foto_capa: foto, midia_ia: true, texto_alt: visual.texto_alternativo }))) return void (await apagar([foto]));
      if (!foto) await anotar(t.clinica, "diretor", `O limite de gasto do mês foi atingido. A capa de “${p.tema}” ficou sem foto.`, { post: p.id, ok: false });
    } catch (e) {
      if (!(e instanceof Parar)) throw e;
      foto = null;
      await anotar(t.clinica, "diretor", `A capa de “${p.tema}” ficou sem foto. ${e.message}`, { post: p.id, ok: false });
    }
  }
  const fotos = await Promise.all(paginas.map((s, i) => { const c = i === 0 ? foto : s.foto; return c ? baixar(c) : null; }));
  const imagens = await desenharCarrossel(paginas, { fotos, rodape: ctx.clinica.nome });
  const novos: string[] = [];
  const comCaminhos = () => paginas.map((s, i) => ({ ...s, caminho: novos[i] }));
  let guardou = false;
  try {
    for (const x of imagens) novos.push(await guardar(t.clinica, p.id, "image/jpeg", x));
    guardou = await gravar(t, { slides: comCaminhos(), midia_caminho: novos[0], midia_mime: "image/jpeg", status: "revisao", tentativas: 0, erro: null, ...LIVRE });
  } finally {
    if (!guardou) await apagar(novos);
  }
  if (!guardou) return;
  const ficam = arquivosDoPost({ foto_capa: foto, slides: comCaminhos() });
  await apagar(arquivosDoPost(p).filter((c) => !ficam.includes(c)));
  await anotar(t.clinica, "diretor", `Montou o carrossel “${p.tema}” com ${novos.length} páginas`, { post: p.id });
}

/** A IA escolhida olha a imagem; vídeo só o Gemini entende. Sem ele, o parecer diz que o vídeo não foi visto. */
async function prepararRevisao(clinicaId: string, p: Post): Promise<{ ia: Ia; anexo?: Anexo }> {
  const ia = await exigirIa(clinicaId);
  if (!p.midia_caminho || !p.midia_mime) return { ia };
  if (p.formato === "carrossel") {
    const paginas = await Promise.all((p.slides ?? []).flatMap((s) => (s.caminho ? [baixar(s.caminho)] : [])));
    return paginas.length ? { ia, anexo: { mime: "image/jpeg", base64: (await folhaDeContato(paginas)).toString("base64") } } : { ia };
  }
  if (p.midia_mime === "image/jpeg") return { ia, anexo: { mime: p.midia_mime, base64: (await baixar(p.midia_caminho)).toString("base64") } };
  const chave = ia.provedor === "gemini" ? ia.chave : await lerChave(clinicaId, "gemini");
  if (!chave) return { ia };
  const dados = await baixar(p.midia_caminho);
  if (dados.length > MAX_VIDEO_REVISAO) return { ia };
  return { ia: ia.provedor === "gemini" ? ia : { provedor: "gemini", modelo: DADOS_PROVEDOR.gemini.sugeridos[0], chave }, anexo: { mime: p.midia_mime, base64: dados.toString("base64") } };
}

async function fazerRevisao(t: Trabalho, p: Post) {
  const { ia, anexo } = await prepararRevisao(t.clinica, p);
  const r = await revisar(ia, await montarContexto(t.clinica), p, anexo);
  const midia = anexo ? r.problemas_midia : [];
  const problemas = [...r.problemas_texto, ...midia];
  const parecer: Parecer = { aprovado: !problemas.length, problemas, viuMidia: Boolean(anexo) };

  // uma chance de a própria equipe corrigir; depois disso quem decide é a pessoa
  // com fotos nas páginas não dá para saber qual refazer sem pagar todas de novo: a pessoa escolhe
  const trocarMidia = midia.length > 0 && p.midia_ia && !p.slides?.some((s) => s.foto);
  // material interno não volta para correção: reescrever por regra de publicidade tiraria justamente o que foi pedido
  if (!ehInterno(p) && p.refacoes < 1 && (r.problemas_texto.length || trocarMidia)) {
    const campos = {
      status: r.problemas_texto.length ? "redacao" : "midia", refacoes: p.refacoes + 1, parecer, tentativas: 0, erro: null,
      instrucao: [p.instrucao, `Corrigir: ${problemas.join(" ")}`].filter(Boolean).join("\n").slice(-1500),
      ...(trocarMidia ? { midia_caminho: null, midia_mime: null, midia_ia: false, ...(p.formato === "carrossel" ? { foto_capa: null, slides: (p.slides ?? []).map(({ titulo, texto }) => ({ titulo, texto })) } : {}) } : {}), ...LIVRE,
    };
    if (await gravar(t, campos)) {
      if (trocarMidia) await apagar(arquivosDoPost(p));
      await anotar(t.clinica, "revisor", `Pediu correção em “${p.tema}”: ${problemas.join(" ")}`, { post: p.id, ok: false });
    }
    return;
  }
  if (await gravar(t, { status: "aprovacao", parecer, tentativas: 0, erro: null, ...LIVRE }))
    await anotar(t.clinica, "revisor", ehInterno(p) ? `Revisou “${p.tema}”. Pronto no acervo interno.${problemas.length ? ` Confira: ${problemas.join(" ")}` : ""}` : parecer.aprovado ? `Revisou “${p.tema}”. Pronto para a sua aprovação.` : `“${p.tema}” precisa da sua atenção: ${problemas.join(" ")}`, { post: p.id, ok: parecer.aprovado });
}

// ---------------------------------------------------------------- publicação (no máximo uma vez)

async function exigirInstagram(clinicaId: string): Promise<AcessoInstagram> {
  const ig = await lerInstagram(clinicaId);
  if (!ig) throw new Parar("Conecte o Instagram em Configurações → Instagram e aprove de novo.");
  return ig;
}

async function iniciarPublicacao(t: Trabalho, p: Post) {
  if (ehInterno(p)) throw new Parar(NAO_PUBLICA_INTERNO);
  const ig = await exigirInstagram(t.clinica);
  const url = await enderecoDeLeitura(p.midia_caminho!);
  if (!/^https:/.test(url)) throw new Parar("O Instagram precisa buscar o arquivo pela internet, e o seu Supabase está em um endereço local.");
  const paginas = p.formato === "carrossel" ? await Promise.all((p.slides ?? []).map(async (s) => ({ url: await enderecoDeLeitura(s.caminho!), alt: [s.titulo, s.texto].filter(Boolean).join(". ") }))) : undefined;
  const container = await criarContainer(ig.token, ig.id, { formato: p.formato, url, texto: p.texto_final!, alt: p.texto_alt, ia: p.midia_ia, paginas });
  await gravar(t, { status: "publicando", container_id: container, publicando_desde: new Date().toISOString(), tentativas: 0, erro: null, reserva: null, reservado_ate: daqui(p.formato === "reel" ? MIN : 5_000) });
}

async function concluir(t: Trabalho, p: Post, midia: string | null, permalink: string | null) {
  if (await gravar(t, { status: "publicado", ig_media_id: midia, permalink, publicado_em: new Date().toISOString(), erro: null, ...LIVRE })) await anotar(t.clinica, "publicador", `Publicou “${p.tema}” no Instagram`, { post: p.id });
}

const CONFIRA = "O Instagram não confirmou a publicação. Olhe o perfil antes de aprovar de novo, para não repetir o post.";

async function continuarPublicacao(t: Trabalho, p: Post) {
  const ig = await exigirInstagram(t.clinica);
  const esperar = () => gravar(t, { reserva: null, reservado_ate: daqui(MIN) });
  const minutos = (Date.now() - Date.parse(p.publicando_desde ?? p.created_at)) / MIN;
  const situacao = await situacaoContainer(ig.token, p.container_id!);

  if (situacao === "PUBLISHED") {
    const m = await acharPublicado(ig.token, ig.id, p.texto_final!, new Date(p.publicando_desde ?? p.created_at)).catch(() => null);
    return concluir(t, p, m?.id ?? null, m?.permalink ?? null);
  }
  // o pedido já saiu e a resposta se perdeu: só observa, NUNCA pede de novo
  if (p.publish_enviado_em) {
    if (Date.now() - Date.parse(p.publish_enviado_em) > 15 * MIN) throw new Parar(CONFIRA);
    return esperar();
  }
  if (situacao === "IN_PROGRESS") {
    if (minutos > 30) throw new Parar("O Instagram demorou demais para preparar o arquivo. Tente aprovar de novo.");
    return esperar();
  }
  if (situacao !== "FINISHED") throw new Parar("O Instagram não aceitou o arquivo. Use foto JPG ou vídeo MP4 vertical (H.264) de 3 segundos ou mais.");

  // gravado ANTES do pedido: se o servidor cair agora, a próxima rodada só confere
  if (!(await gravar(t, { publish_enviado_em: new Date().toISOString() }))) return;
  let midia: string;
  try {
    midia = await publicarContainer(ig.token, ig.id, p.container_id!);
  } catch (e) {
    if (e instanceof ErroInstagram && !e.incerto) throw e;
    return void (await esperar());
  }
  await concluir(t, p, midia, await linkDaMidia(ig.token, midia).catch(() => null));
}

// ---------------------------------------------------------------- ciclo

const RESPONSAVEL: Record<string, Agente> = { plano: "estrategista", analise: "analista", redacao: "redator", midia: "diretor", revisao: "revisor", agendado: "publicador", publicando: "publicador" };
const PASSOS: Record<string, (t: Trabalho, p: Post) => Promise<unknown>> = { redacao: fazerTexto, midia: fazerMidia, revisao: fazerRevisao, agendado: iniciarPublicacao, publicando: continuarPublicacao };

async function executar(t: Trabalho): Promise<void> {
  const doPost = t.tipo in PASSOS;
  const tabela = doPost ? "marketing_posts" : "marketing_pedidos";
  const { data, error } = await criarClienteAdmin().from(tabela).select("*").eq("id", t.id).eq("reserva", t.reserva).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return;
  try {
    if (doPost) await PASSOS[t.tipo](t, data as Post);
    else if (t.tipo === "plano") await fazerPlano(t, data as Pedido);
    else await fazerAnalise(t);
  } catch (e) {
    const conhecido = e instanceof Parar || e instanceof ErroIa || e instanceof ErroInstagram;
    if (!conhecido) console.error(`[marketing] ${t.tipo}:`, e instanceof Error ? e.message.slice(0, 300) : "erro");
    const mensagem = conhecido ? (e as Error).message : "Falha inesperada no sistema.";
    if (e instanceof ErroInstagram && e.acesso) await marcarErroInstagram(t.clinica, mensagem);

    // "publicando" conta pelo relógio (30 min), não por tentativas
    const noAr = t.tipo === "publicando";
    const vencido = noAr && Date.now() - Date.parse((data as Post).publicando_desde ?? "") > 30 * MIN;
    const recusado = e instanceof ErroInstagram && !e.incerto;
    const desistir = e instanceof Parar || recusado || vencido || (!noAr && data.tentativas >= 3);
    const duvida = desistir && (data as Post).publish_enviado_em ? CONFIRA : mensagem;
    const espera = noAr ? MIN : MIN * 2 * data.tentativas;
    if (await gravar(t, { erro: duvida, reserva: null, reservado_ate: desistir ? null : daqui(espera), ...(desistir ? { status: "falhou" } : {}) }, tabela)) {
      if (desistir) await anotar(t.clinica, RESPONSAVEL[t.tipo], duvida, { post: doPost ? t.id : undefined, ok: false });
    }
  }
}

/** Renova toda semana o acesso de 60 dias. */
async function renovarAcessos(): Promise<void> {
  const { data } = await criarClienteAdmin().from("marketing_instagram").select("clinica_id, ig_user_id, usuario, token_cifrado, expira_em").is("erro", null).lt("renovado_em", daqui(-7 * 24 * 60 * MIN)).limit(20);
  for (const l of data ?? []) {
    try {
      const novo = await renovarToken(decifrar(l.token_cifrado));
      await salvarInstagram(l.clinica_id, { id: l.ig_user_id, usuario: l.usuario }, novo.token, novo.expiraEm);
    } catch (e) {
      if (e instanceof ErroInstagram && e.acesso) await marcarErroInstagram(l.clinica_id, e.message);
      else {
        console.error("[marketing] renovar acesso:", e instanceof Error ? e.message.slice(0, 200) : "erro");
        // tenta de novo em 6 horas (ainda sobram semanas de validade)
        await criarClienteAdmin().from("marketing_instagram").update({ renovado_em: daqui((-7 * 24 + 6) * 60 * MIN) }).eq("clinica_id", l.clinica_id);
      }
    }
  }
}

/** Resultados dos últimos 30 dias, a cada 6 horas. */
async function colherMetricas(): Promise<void> {
  const db = criarClienteAdmin();
  const { data } = await db.from("marketing_posts").select("id, clinica_id, formato, ig_media_id").eq("status", "publicado").not("ig_media_id", "is", null).gt("publicado_em", daqui(-30 * 24 * 60 * MIN)).lt("publicado_em", daqui(-60 * MIN)).or(`metricas_em.is.null,metricas_em.lt."${daqui(-6 * 60 * MIN)}"`).order("metricas_em", { nullsFirst: true }).limit(10);
  for (const p of data ?? []) {
    let metricas: Metricas | null = null;
    try {
      const ig = await lerInstagram(p.clinica_id);
      if (ig && !ig.erro) metricas = await lerMetricas(ig.token, p.ig_media_id, p.formato);
    } catch (e) {
      if (e instanceof ErroInstagram && e.acesso) await marcarErroInstagram(p.clinica_id, e.message);
      else console.error("[marketing] resultados:", e instanceof Error ? e.message.slice(0, 200) : "erro");
    }
    // marca a hora mesmo se falhou, para um post com problema não travar a fila; o último resultado bom fica
    await db.from("marketing_posts").update({ metricas_em: new Date().toISOString(), ...(metricas && Object.keys(metricas).length ? { metricas } : {}) }).eq("id", p.id);
  }
}

/** Uma rodada da equipe. Roda em ciclo próprio: gerar vídeo leva minutos e não pode atrasar WhatsApp e lembretes. */
export async function processarMarketing(): Promise<number> {
  const db = criarClienteAdmin();
  const semana = await db.rpc("marketing_semana");
  if (semana.error) {
    if (/schema cache|does not exist/i.test(semana.error.message)) return 0; // migration 0030 ainda não aplicada
    throw new Error(semana.error.message);
  }
  await renovarAcessos();
  let feitos = 0;
  for (; feitos < POR_RODADA; feitos++) {
    const { data, error } = await db.rpc("marketing_reservar");
    if (error) throw new Error(error.message);
    const t = (data as Trabalho[] | null)?.[0];
    if (!t) break;
    await executar(t);
  }
  await colherMetricas();
  return feitos;
}
