"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { criarClienteServidor } from "@/lib/supabase/server";
import { localParaDate } from "@/modules/agenda/tempo";
import { listarModelos } from "@/modules/agente/agente";
import { gravarChave, iaDaClinica, lerChave } from "@/modules/agente/dados";
import { ErroIa } from "@/modules/agente/ia";
import { conversar } from "./agentes";
import { apagar, baixar, enderecoDeEnvio, espiar, guardar, novoCaminho } from "./armazenamento";
import { montarContexto, removerInstagram, salvarInstagram } from "./dados";
import { montarAntesDepois } from "./desenhar";
import { normalizarImagem, reduzirParaIa } from "./gerar-midia";
import { conferirConta, ErroInstagram, renovarToken } from "./instagram";
import { AGENTES_CONVERSA, arquivosDoPost, ehInterno, FORMATOS, MAX_IMAGEM_BYTES, MAX_IMAGENS_CONVERSA, MAX_TEXTO_PAGINA, MAX_TITULO_PAGINA, MAX_VIDEO_BYTES, montarTexto, NAO_PUBLICA_INTERNO, normalizarHashtags, OBJETIVO_INTERNO, problemaNoTexto, reconhecerMidia, type AgenteConversa, type Formato, type Proposta, type Slide } from "./tipos";

const RAIZ = "/campanhas/equipe";
const CONFIGURAR = `${RAIZ}/configurar`;
const INSTAGRAM = "/configuracoes/instagram";
const DESATUALIZADO = "Falta uma atualização do banco de dados: rode no Supabase o arquivo atualizar-0030-e-0031.sql e tente de novo.";
const erroBanco = (e: { code?: string; message: string }) => (/schema cache|does not exist|marketing_posts_formato_check|Preencha primeiro as informações/i.test(e.message) ? DESATUALIZADO : mensagemErroBanco(e));
const erroGeral = (e: unknown, onde: string): string => {
  if (e instanceof ErroInstagram || e instanceof ErroIa) return e.message;
  const m = e instanceof Error ? e.message : "";
  if (/schema cache|does not exist/i.test(m)) return DESATUALIZADO;
  console.error(`[marketing] ${onde}:`, m.slice(0, 200));
  return "Não foi possível concluir. Tente novamente.";
};

/** Chama uma função do banco com a sessão da pessoa: a permissão é conferida lá também. */
async function noBanco(fn: string, args: Record<string, unknown>): Promise<string | null> {
  const { error } = await (await criarClienteServidor()).rpc(fn, args);
  return error ? erroBanco(error) : null;
}

/** Sem a identificação do profissional, só com a declaração de ciência (fica gravada no post). */
async function aprovarNoBanco(fd: FormData, id: string, versao: number, publicarEm: string | null, jaPubliquei: boolean): Promise<string | null> {
  const base = { p_id: id, p_versao: versao };
  if (fd.get("ciente") !== "on") return jaPubliquei ? noBanco("marketing_publiquei", base) : noBanco("marketing_aprovar", { ...base, p_publicar_em: publicarEm });
  const erro = await noBanco("marketing_aprovar_ciente", { ...base, p_publicar_em: publicarEm, p_ja_publiquei: jaPubliquei });
  return erro === DESATUALIZADO ? "Falta uma atualização do banco de dados: rode no Supabase o arquivo atualizar-0032.sql e tente de novo." : erro;
}

// ------------------------------------------------------------------ configuração

const config = z.object({
  publico: z.string().trim().min(3, "Descreva quem você quer alcançar").max(1000),
  tom: z.string().trim().max(500),
  objetivos: z.string().trim().max(1000),
  evitar: z.string().trim().max(1000),
  assinatura: z.string().trim().min(5, "Informe nome, conselho e número").max(200),
  posts_semana: z.coerce.number({ error: "Informe um número" }).int().min(1, "Mínimo 1").max(7, "Máximo 7"),
  limite_mensal_usd: z.coerce.number({ error: "Informe um número" }).min(0, "Mínimo 0").max(1000, "Máximo 1.000"),
  automatico: z.boolean(),
  gerar_midia: z.boolean(),
});

export async function salvarConfigMarketing(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const lido = config.safeParse({ ...Object.fromEntries(fd), automatico: fd.get("automatico") === "on", gerar_midia: fd.get("gerar_midia") === "on" });
  if (!lido.success) return { erros: errosDoZod(lido.error), valores };
  const { error } = await (await criarClienteServidor()).from("marketing_config").upsert({ clinica_id: perfil.clinicaId, ...lido.data });
  if (error) return { erro: erroBanco(error), valores };
  revalidatePath(RAIZ, "layout");
  redirect(`${CONFIGURAR}?salvo=1`);
}

export async function conectarInstagram(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const token = String(fd.get("token") ?? "").trim();
  if (!/^[\x21-\x7e]{50,1000}$/.test(token)) return { erros: { token: "Este código não parece completo. Copie de novo, sem espaços." } };
  try {
    const conta = await conferirConta(token);
    // código com menos de 24 h ainda não renova: vale 60 dias e a rotina renova depois
    const novo = await renovarToken(token).catch(() => ({ token, expiraEm: new Date(Date.now() + 60 * 86_400_000) }));
    await salvarInstagram(perfil.clinicaId, conta, novo.token, novo.expiraEm);
  } catch (e) {
    return { erro: erroGeral(e, "conectar") };
  }
  revalidatePath(RAIZ, "layout");
  revalidatePath(INSTAGRAM);
  redirect(`${INSTAGRAM}?conectado=1`);
}

export async function desconectarInstagram(): Promise<void> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  await removerInstagram(perfil.clinicaId);
  revalidatePath(RAIZ, "layout");
  revalidatePath(INSTAGRAM);
  redirect(`${INSTAGRAM}?desconectado=1`);
}

/** Guarda só a chave do Gemini: a IA que atende no WhatsApp continua a mesma. */
export async function salvarChaveGemini(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const chave = String(fd.get("chave") ?? "").trim();
  if (!/^[\x21-\x7e]{20,300}$/.test(chave)) return { erros: { chave: "Esta chave não parece completa. Copie de novo, sem espaços." } };
  try {
    await listarModelos("gemini", chave);
    await gravarChave(perfil.clinicaId, "gemini", chave);
  } catch (e) {
    return { erro: erroGeral(e, "chave") };
  }
  revalidatePath(RAIZ, "layout");
  redirect(`${CONFIGURAR}?chave=1`);
}

// ------------------------------------------------------------------ conversa

const falas = z.array(z.object({ de: z.enum(["pessoa", "agente"]), texto: z.string().trim().min(1).max(7000) })).min(1).max(20);

/** Confere pelo conteúdo e regrava em JPEG, sem os dados da câmera. null = não é uma foto que dê para abrir. */
async function lerFoto(f: FormDataEntryValue | null): Promise<Buffer | null> {
  if (!(f instanceof File) || !f.size || f.size > MAX_IMAGEM_BYTES) return null;
  const dados = Buffer.from(await f.arrayBuffer());
  return reconhecerMidia(dados) === "imagem" ? dados : null;
}

/** Só conversa: não grava, não cria post e não gera mídia. O histórico vem do navegador e é tratado como texto. */
export async function conversarComAgente(agente: AgenteConversa, historico: { de: "pessoa" | "agente"; texto: string }[], imagens?: FormData): Promise<{ erro: string } | { mensagem: string; proposta: Proposta | null }> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const lido = falas.safeParse(historico);
  if (!AGENTES_CONVERSA.includes(agente) || !lido.success) return { erro: "Não foi possível ler a conversa. Limpe a conversa e tente de novo." };
  // a IA exige que a conversa comece e termine com a pessoa
  const turnos = lido.data.slice(Math.max(0, lido.data.findIndex((f) => f.de === "pessoa")));
  if (turnos.at(-1)?.de !== "pessoa") return { erro: "Escreva a sua mensagem." };
  if (turnos.at(-1)!.texto.length > 2000) return { erro: "Use no máximo 2.000 caracteres." };
  const arquivos = imagens?.getAll("imagem") ?? [];
  if (arquivos.length > MAX_IMAGENS_CONVERSA) return { erro: `Envie no máximo ${MAX_IMAGENS_CONVERSA} imagens por vez.` };
  const anexos: { mime: string; base64: string }[] = [];
  for (const f of arquivos) {
    const jpeg = await lerFoto(f).then((d) => d && reduzirParaIa(d)).catch(() => null);
    if (!jpeg) return { erro: "Não foi possível abrir uma das imagens. Use JPG, PNG ou WebP." };
    anexos.push({ mime: "image/jpeg", base64: jpeg.toString("base64") });
  }
  try {
    const ia = await iaDaClinica(perfil.clinicaId);
    if (!ia) return { erro: "Falta a chave da IA. Cadastre em Configurações → Assistente de IA." };
    return await conversar(ia, await montarContexto(perfil.clinicaId), agente, turnos.map((f) => ({ role: f.de === "pessoa" ? ("user" as const) : ("assistant" as const), content: f.texto })), anexos);
  } catch (e) {
    return { erro: erroGeral(e, "conversa") };
  }
}

// ------------------------------------------------------------------ pedidos à equipe

export async function pedirPlano(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  const quantidade = Number(fd.get("quantidade"));
  const tema = String(fd.get("tema") ?? "").trim();
  if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > 7) return { erro: "Escolha de 1 a 7 posts." };
  if (tema.length > 500) return { erro: "Use no máximo 500 caracteres no assunto." };
  const erro = await noBanco("marketing_pedir", { p_tipo: "plano", p_tema: tema, p_quantidade: quantidade });
  if (erro) return { erro, valores: valoresDoForm(fd) };
  revalidatePath(RAIZ);
  return { ok: true, mensagem: "Pedido feito. O estrategista começa em alguns segundos." };
}

export async function pedirAnalise(): Promise<EstadoAcao> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  const erro = await noBanco("marketing_pedir", { p_tipo: "analise" });
  if (erro) return { erro };
  revalidatePath(`${RAIZ}/resultados`);
  return { ok: true, mensagem: "O analista começa em alguns segundos." };
}

export async function criarPost(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const lido = z.object({ tema: z.string().trim().min(3, "Diga o assunto do post").max(300), formato: z.enum(FORMATOS), instrucao: z.string().trim().max(1500, "No máximo 1.500 caracteres") }).safeParse(Object.fromEntries(fd));
  if (!lido.success) return { erros: errosDoZod(lido.error), valores };
  const interno = fd.get("interno") === "on";
  // foto anexada na conversa: vira a imagem do post ou a capa do carrossel
  let foto: Buffer | null = null;
  if (fd.has("foto")) {
    if (lido.data.formato === "reel") return { erro: "Para vídeo, crie o post e envie o seu arquivo na página dele.", valores };
    foto = await lerFoto(fd.get("foto")).then((d) => d && normalizarImagem(d)).catch(() => null);
    if (foto && fd.has("foto2") && lido.data.formato === "imagem") {
      const [antes, depois] = await Promise.all([lerFoto(fd.get("foto")), lerFoto(fd.get("foto2"))]);
      foto = antes && depois ? await montarAntesDepois(antes, depois).catch(() => null) : null;
    }
    if (!foto) return { erro: "Não foi possível abrir a foto. Use JPG, PNG ou WebP.", valores };
  }
  const { data, error } = await (await criarClienteServidor()).rpc("marketing_criar_post", { p_tema: lido.data.tema, p_formato: lido.data.formato, p_instrucao: lido.data.instrucao, p_midia_propria: Boolean(foto) || fd.get("midia_propria") === "on" });
  if (error) return { erro: erroBanco(error), valores };
  if (interno) {
    // sem a marca o material poderia ser publicado: se ela não for gravada, o post não fica
    const { error: falha } = await criarClienteAdmin().from("marketing_posts").update({ objetivo: OBJETIVO_INTERNO }).eq("id", data).eq("clinica_id", perfil.clinicaId);
    if (falha) {
      await noBanco("marketing_descartar", { p_id: data });
      return { erro: erroGeral(new Error(falha.message), "acervo interno"), valores };
    }
  }
  if (foto) {
    try {
      const caminho = await guardar(perfil.clinicaId, data, "image/jpeg", foto);
      const campos = lido.data.formato === "carrossel" ? { foto_capa: caminho } : { midia_caminho: caminho, midia_mime: "image/jpeg" };
      const { error: falha } = await criarClienteAdmin().from("marketing_posts").update(campos).eq("id", data).eq("clinica_id", perfil.clinicaId);
      if (falha) {
        await apagar([caminho]);
        throw new Error(falha.message);
      }
    } catch (e) {
      erroGeral(e, "foto da conversa"); // o post já existe e a página dele pede o arquivo: não cria outro
    }
  }
  revalidatePath(RAIZ);
  redirect(`${RAIZ}/${data}`);
}

// ------------------------------------------------------------------ um post

const uuid = (id: string) => z.uuid().safeParse(id).success;

export async function editarPost(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid(id)) return { erro: "Post inválido." };
  const supabase = await criarClienteServidor();
  const legenda = String(fd.get("legenda") ?? "").replace(/\r\n/g, "\n").trim();
  const hashtags = normalizarHashtags(String(fd.get("hashtags") ?? ""));
  const alt = String(fd.get("texto_alt") ?? "").trim();
  if (!legenda) return { erros: { legenda: "Escreva a legenda." }, valores: valoresDoForm(fd) };
  if (alt.length > 1000) return { erros: { texto_alt: "No máximo 1.000 caracteres." }, valores: valoresDoForm(fd) };
  const { data: cfg } = await supabase.from("marketing_config").select("assinatura").maybeSingle();
  const problema = problemaNoTexto(montarTexto(legenda, cfg?.assinatura ?? "", hashtags));
  if (problema) return { erros: { legenda: problema }, valores: valoresDoForm(fd) };
  const erro = await noBanco("marketing_editar", { p_id: id, p_legenda: legenda, p_hashtags: hashtags, p_texto_alt: alt });
  if (erro) return { erro, valores: valoresDoForm(fd) };
  revalidatePath(`${RAIZ}/${id}`);
  return { ok: true, mensagem: "Texto salvo." };
}

export async function aprovarPost(id: string, versao: number, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid(id) || !Number.isInteger(versao)) return { erro: "Post inválido." };
  const agora = fd.get("quando") === "agora";
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(String(fd.get("publicar_em") ?? ""));
  if (!agora && !m) return { erro: "Escolha o dia e a hora." };
  const { data: post } = await (await criarClienteServidor()).from("marketing_posts").select("legenda, hashtags, objetivo").eq("id", id).maybeSingle();
  const { data: ig } = await criarClienteAdmin().from("marketing_instagram").select("erro").eq("clinica_id", perfil.clinicaId).maybeSingle();
  if (!post) return { erro: "Post não encontrado." };
  if (ehInterno(post)) return { erro: NAO_PUBLICA_INTERNO };
  if (!ig || ig.erro) return { erro: "Conecte o Instagram em Configurações → Instagram antes de aprovar." };
  const problema = problemaNoTexto(montarTexto(post.legenda, "", post.hashtags)); // menções e hashtags; o tamanho final é conferido no banco
  if (problema) return { erro: problema };
  const erro = await aprovarNoBanco(fd, id, versao, agora ? null : localParaDate(m![1], m![2], perfil.fusoHorario).toISOString(), false);
  if (erro) return { erro };
  revalidatePath(RAIZ, "layout");
  redirect(`${RAIZ}/${id}?aprovado=1`);
}

/** A pessoa publicou pelo aplicativo do Instagram: nada é enviado, só tira o post da fila. */
export async function publiqueiPost(id: string, versao: number, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid(id) || !Number.isInteger(versao)) return { erro: "Post inválido." };
  const { data: post } = await (await criarClienteServidor()).from("marketing_posts").select("objetivo").eq("id", id).maybeSingle();
  if (!post) return { erro: "Post não encontrado." };
  if (ehInterno(post)) return { erro: NAO_PUBLICA_INTERNO };
  const erro = await aprovarNoBanco(fd, id, versao, null, true);
  if (erro) return { erro };
  revalidatePath(RAIZ, "layout");
  redirect(`${RAIZ}/${id}`);
}

/** Corrige o texto das páginas do carrossel. A equipe redesenha, sem gerar foto nova. */
export async function salvarPaginas(id: string, versao: number, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const post = await postEditavel(id);
  if (!post || post.formato !== "carrossel" || !post.slides.length) return { erro: "Este carrossel não pode ser editado agora." };
  const slides: Slide[] = post.slides.map((s, i) => ({ titulo: String(fd.get(`titulo_${i}`) ?? "").trim(), texto: String(fd.get(`texto_${i}`) ?? "").replace(/\s+/g, " ").trim(), ...(s.caminho ? { caminho: s.caminho } : {}), ...(s.foto ? { foto: s.foto } : {}) }));
  const ruim = slides.findIndex((s) => s.titulo.length < 2 || s.titulo.length > MAX_TITULO_PAGINA || s.texto.length > MAX_TEXTO_PAGINA);
  if (ruim >= 0) return { erro: `Página ${ruim + 1}: o título precisa ter de 2 a ${MAX_TITULO_PAGINA} letras e o texto, no máximo ${MAX_TEXTO_PAGINA}.` };
  const { data, error } = await criarClienteAdmin()
    .from("marketing_posts")
    // refacoes 1: o revisor opina, mas não reescreve o que a pessoa escreveu; sem foto na capa, continua sem
    .update({ slides, status: "midia", midia_propria: post.midia_propria || !post.foto_capa, refacoes: 1, tentativas: 0, erro: null, reserva: null, reservado_ate: null })
    .eq("id", id)
    .eq("clinica_id", perfil.clinicaId)
    .eq("versao", versao)
    .in("status", ["aprovacao", "agendado", "falhou"])
    .select("id");
  if (error) return { erro: erroBanco(error) };
  if (!data?.length) return { erro: "O post mudou depois que você abriu a página. Recarregue e tente de novo." };
  revalidatePath(`${RAIZ}/${id}`);
  return { ok: true, mensagem: "Páginas salvas. A equipe está redesenhando." };
}

/** Cria com IA, ou tira, a foto das páginas marcadas do carrossel. O texto não muda. */
export async function fotosDasPaginas(id: string, versao: number, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const post = await postEditavel(id);
  if (!post || post.formato !== "carrossel" || post.slides.length < 2) return { erro: "Este carrossel não pode ser alterado agora." };
  const marcadas = new Set(fd.getAll("pagina").map(Number));
  if (!marcadas.size || [...marcadas].some((i) => !Number.isInteger(i) || i < 0 || i >= post.slides.length)) return { erro: "Marque pelo menos uma página." };
  const instrucao = String(fd.get("instrucao") ?? "").trim();
  if (instrucao.length > 1500) return { erro: "No máximo 1.500 caracteres." };
  const tirar = fd.get("acao") === "tirar";
  if (!tirar) {
    const { data: cfg } = await criarClienteAdmin().from("marketing_config").select("gerar_midia").eq("clinica_id", perfil.clinicaId).maybeSingle();
    if (cfg && !cfg.gerar_midia) return { erro: "A criação de imagens está desligada. Ligue em Configurar equipe." };
    if (!(await lerChave(perfil.clinicaId, "gemini"))) return { erro: "Falta a chave do Gemini, que cria as imagens. Cadastre em Configurar equipe." };
  }
  const slides: Slide[] = post.slides.map(({ titulo, texto, caminho, foto }, i) => ({
    titulo, texto, ...(caminho ? { caminho } : {}),
    ...(foto && !(tirar && marcadas.has(i)) ? { foto } : {}), ...(!tirar && marcadas.has(i) ? { pedir_foto: true } : {}),
  }));
  const semCapa = tirar && marcadas.has(0);
  const { data, error } = await criarClienteAdmin()
    .from("marketing_posts")
    .update({
      slides, status: "midia", ...(instrucao && !tirar ? { instrucao } : {}), ...(semCapa ? { foto_capa: null } : {}),
      // só some o aviso de IA quando não sobra nenhuma foto
      ...(tirar && !slides.some((s) => s.foto) && (semCapa || !post.foto_capa) ? { midia_ia: false } : {}),
      // a capa só muda se foi marcada; refacoes 1: o revisor opina, mas não refaz nada sozinho
      midia_propria: true, refacoes: 1, tentativas: 0, erro: null, reserva: null, reservado_ate: null })
    .eq("id", id)
    .eq("clinica_id", perfil.clinicaId)
    .eq("versao", versao)
    .in("status", ["aprovacao", "agendado", "falhou"])
    .select("id");
  if (error) return { erro: erroBanco(error) };
  if (!data?.length) return { erro: "O post mudou depois que você abriu a página. Recarregue e tente de novo." };
  if (tirar) await apagar([semCapa ? post.foto_capa : null, ...post.slides.map((s, i) => (marcadas.has(i) ? s.foto : null))]);
  revalidatePath(`${RAIZ}/${id}`);
  return { ok: true, mensagem: tirar ? "A equipe está redesenhando as páginas." : "A equipe está criando as fotos." };
}

export async function refazerPost(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid(id)) return { erro: "Post inválido." };
  const instrucao = String(fd.get("instrucao") ?? "").trim();
  if (instrucao.length > 1500) return { erro: "No máximo 1.500 caracteres." };
  const supabase = await criarClienteServidor();
  const { data: antes } = await supabase.from("marketing_posts").select("midia_caminho, foto_capa, slides").eq("id", id).maybeSingle();
  const erro = await noBanco("marketing_refazer", { p_id: id, p_instrucao: instrucao, p_nova_midia: fd.get("nova_midia") === "on" });
  if (erro) return { erro };
  const { data: depois } = await supabase.from("marketing_posts").select("midia_caminho, foto_capa, slides").eq("id", id).maybeSingle();
  const ficam = arquivosDoPost(depois);
  if (depois) await apagar(arquivosDoPost(antes).filter((c) => !ficam.includes(c)));
  revalidatePath(`${RAIZ}/${id}`);
  return { ok: true, mensagem: "A equipe está refazendo." };
}

export async function descartarPost(id: string): Promise<void> {
  await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!uuid(id)) redirect(RAIZ);
  const { data } = await (await criarClienteServidor()).from("marketing_posts").select("midia_caminho, foto_capa, slides").eq("id", id).maybeSingle();
  const erro = await noBanco("marketing_descartar", { p_id: id });
  if (erro) redirect(`${RAIZ}/${id}?erro=${encodeURIComponent(erro)}`);
  await apagar(arquivosDoPost(data));
  revalidatePath(RAIZ);
  redirect(`${RAIZ}?descartado=1`);
}

// ------------------------------------------------------------------ foto ou vídeo próprio

export type EnvioMidia = { erro: string } | { url: string; caminho: string };
type PostMidia = { clinica_id: string; formato: Formato; midia_caminho: string | null; midia_propria: boolean; foto_capa: string | null; slides: Slide[] };

async function postEditavel(id: string): Promise<PostMidia | null> {
  if (!uuid(id)) return null;
  const { data } = await (await criarClienteServidor()).from("marketing_posts").select("clinica_id, formato, midia_caminho, midia_propria, foto_capa, slides").eq("id", id).in("status", ["aprovacao", "agendado", "falhou"]).maybeSingle();
  return data as PostMidia | null;
}

export async function prepararEnvio(id: string, tamanho: number): Promise<EnvioMidia> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const post = await postEditavel(id);
  if (!post) return { erro: "Este post não aceita arquivo agora." };
  const max = post.formato === "reel" ? MAX_VIDEO_BYTES : MAX_IMAGEM_BYTES;
  if (!(tamanho > 0 && tamanho <= max)) return { erro: `O arquivo passa de ${max / 1024 / 1024} MB.` };
  try {
    const caminho = novoCaminho(perfil.clinicaId, id);
    return { url: await enderecoDeEnvio(caminho), caminho };
  } catch (e) {
    return { erro: erroGeral(e, "preparar envio") };
  }
}

/** Confere o conteúdo do que chegou (nunca o nome) e só então troca a mídia. O revisor olha de novo. */
export async function confirmarEnvio(id: string, caminho: string): Promise<{ erro?: string }> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const post = await postEditavel(id);
  if (!post) return { erro: "Este post não aceita arquivo agora." };
  if (!caminho.startsWith(`${perfil.clinicaId}/${id}/`) || !/^[\w/-]+$/.test(caminho) || caminho === post.midia_caminho) return { erro: "Arquivo inválido." };
  let final = caminho;
  try {
    const { inicio, tamanho } = await espiar(caminho);
    const tipo = reconhecerMidia(inicio);
    const recusar = async (erro: string) => {
      await apagar([caminho]);
      return { erro };
    };
    if (post.formato === "reel" ? !tipo?.startsWith("video/") : tipo !== "imagem") return recusar(post.formato === "reel" ? "Envie um vídeo MP4 ou MOV." : "Envie uma foto JPG, PNG ou WebP.");
    if (post.formato === "carrossel" && post.slides.length < 2) return recusar("As páginas ainda não foram escritas. Peça para a equipe refazer e depois envie a foto.");
    if (tamanho > (post.formato === "reel" ? MAX_VIDEO_BYTES : MAX_IMAGEM_BYTES)) return recusar("O arquivo é grande demais.");
    let mime: string = tipo!;
    if (tipo === "imagem") {
      let jpeg: Buffer;
      try {
        jpeg = await normalizarImagem(await baixar(caminho));
      } catch {
        return recusar("Não foi possível abrir esta foto. Tente outra.");
      }
      mime = "image/jpeg";
      final = await guardar(perfil.clinicaId, id, mime, jpeg);
      await apagar([caminho]);
    }
    const { data, error } = await criarClienteAdmin()
      .from("marketing_posts")
      .update({
        // no carrossel a foto vai para a capa e a equipe redesenha as páginas
        ...(post.formato === "carrossel" ? { foto_capa: final, status: "midia" } : { midia_caminho: final, midia_mime: mime, status: "revisao" }),
        midia_ia: post.formato === "carrossel" && post.slides.some((s) => s.foto), midia_propria: true, refacoes: 1, tentativas: 0, erro: null, reserva: null, reservado_ate: null })
      .eq("id", id)
      .eq("clinica_id", perfil.clinicaId)
      .in("status", ["aprovacao", "agendado", "falhou"])
      .select("id");
    if (error || !data?.length) {
      await apagar([final]);
      return { erro: error ? erroBanco(error) : "Este post não aceita arquivo agora." };
    }
    await apagar([post.formato === "carrossel" ? post.foto_capa : post.midia_caminho]);
  } catch (e) {
    return { erro: erroGeral(e, "envio") };
  }
  revalidatePath(`${RAIZ}/${id}`);
  return {};
}
