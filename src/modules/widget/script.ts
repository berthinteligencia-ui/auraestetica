/**
 * Código que roda no app Scriptable (iPhone). Função pura: só monta o texto.
 * Vai por WhatsApp, então não usa asterisco, crase ou til, que viram formatação.
 */
export type AcessoWidget = { url: string; chavePublica: string; codigo: string };

const CORPO = `
const FAMILIA = config.widgetFamily || "large";
const NA_TELA_BLOQUEADA = FAMILIA.startsWith("accessory");
const NO_WIDGET = config.runsInWidget || config.runsInAccessoryWidget;
const BRANCO = new Color("#FFFFFF");
const SUAVE = new Color("#FFFFFF", 0.66);
const CARTAO = new Color("#FFFFFF", 0.1);
const AMBAR = new Color("#FFC46B");
const CORAL = new Color("#FFA196");
const MENTA = new Color("#7FE3BF");

const arquivos = FileManager.local();
const COPIA = arquivos.joinPath(arquivos.documentsDirectory(), "aura-widget.json");

async function buscar() {
  const r = new Request(ENDERECO + "/rest/v1/rpc/widget_resumo");
  r.method = "POST";
  r.timeoutInterval = 15;
  r.headers = { "Content-Type": "application/json", apikey: CHAVE, Authorization: "Bearer " + CHAVE };
  r.body = JSON.stringify({ p_token: CODIGO });
  const dados = await r.loadJSON();
  if (r.response.statusCode !== 200) throw new Error("falha");
  return dados;
}

async function carregar() {
  try {
    const dados = await buscar();
    if (!dados) {
      if (arquivos.fileExists(COPIA)) arquivos.remove(COPIA);
      return { aviso: "Acesso desativado. Peça um novo código no sistema." };
    }
    arquivos.writeString(COPIA, JSON.stringify({ dados: dados, em: Date.now() }));
    return { dados: dados };
  } catch (e) {
    if (!arquivos.fileExists(COPIA)) return { aviso: "Sem conexão. Tento de novo em alguns minutos." };
    const c = JSON.parse(arquivos.readString(COPIA));
    return { dados: c.dados, em: c.em };
  }
}

function tempo(desde) {
  const min = Math.max(0, Math.round((Date.now() - new Date(desde).getTime()) / 60000));
  if (min < 60) return min + " min";
  if (min < 1440) return Math.floor(min / 60) + " h";
  return Math.floor(min / 1440) + " d";
}
const espera = (desde) => "há " + tempo(desde);
const maiuscula = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const hora = (ms) => new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

// pedido e cancelamento viram o mesmo tipo de linha
const dePedido = (i) => ({ icone: "clock.fill", cor: AMBAR, classe: "ambar", nome: maiuscula(i.nome), detalhe: i.texto, lado: espera(i.desde) });
const deCancelado = (i) => ({ icone: "xmark", cor: CORAL, classe: "coral", nome: maiuscula(i.nome), detalhe: i.texto + (i.por ? " · " + i.por : ""), lado: i.quando });

// até 2 de cada; a sobra de um lado vai para o outro
function escolher(p, c, maximo) {
  const a = p.itens.map(dePedido);
  const b = c.itens.map(deCancelado);
  if (!a.length) a.push({ icone: "checkmark", cor: MENTA, classe: "menta", nome: "Equipe em dia", detalhe: "Nenhum pedido esperando resposta", lado: "" });
  if (!b.length) b.push({ icone: "calendar", cor: MENTA, classe: "menta", nome: "Sem cancelamentos", detalhe: "Nos últimos 3 dias", lado: "" });
  const deB = Math.min(b.length, Math.max(Math.floor(maximo / 2), maximo - a.length));
  return a.slice(0, maximo - deB).concat(b.slice(0, deB));
}

function texto(pilha, frase, tamanho, corDoTexto, forte) {
  const t = pilha.addText(String(frase));
  t.font = forte ? Font.semiboldSystemFont(tamanho) : Font.systemFont(tamanho);
  if (corDoTexto) t.textColor = corDoTexto;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.75;
  return t;
}

function simbolo(pilha, nome, corDoIcone, lado) {
  const bola = pilha.addStack();
  bola.size = new Size(lado, lado);
  bola.cornerRadius = lado / 2;
  bola.backgroundColor = new Color("#" + corDoIcone.hex.replace("#", ""), 0.2);
  bola.centerAlignContent();
  const s = SFSymbol.named(nome);
  s.applySemiboldWeight();
  const img = bola.addImage(s.image);
  img.imageSize = new Size(lado / 2, lado / 2);
  img.tintColor = corDoIcone;
}

// medidas: nenhum iPhone tem widget menor do que isto para a tela dele
const TELA = Device.screenSize();
const TELA_BAIXA = Math.max(TELA.width, TELA.height) < 700;
const LARGURA = Math.round(Math.min(TELA.width, TELA.height) / 1.185);
const ALTURA_GRANDE = LARGURA + (TELA_BAIXA ? 4 : 18);
const ALTURA_MEDIA = TELA_BAIXA ? 146 : 154;

function cartao(pilha, largura, altura) {
  const c = pilha.addStack();
  c.size = new Size(largura, altura);
  c.backgroundColor = CARTAO;
  c.cornerRadius = 16;
  return c;
}

function cabecalho(w, r) {
  const topo = w.addStack();
  topo.size = new Size(LARGURA - 32, 22);
  topo.centerAlignContent();
  texto(topo, r.dados.clinica || "Clínica", 15, BRANCO, true);
  topo.addSpacer();
  texto(topo, r.em ? "Sem conexão, " + espera(r.em) : hora(Date.now()), 11, r.em ? AMBAR : SUAVE);
}

function total(pilha, largura, altura, valor, rotulo, corDoTotal) {
  const c = cartao(pilha, largura, altura);
  c.centerAlignContent();
  c.setPadding(0, 12, 0, 10);
  const viva = valor ? corDoTotal : MENTA;
  texto(c, valor, 32, viva, true);
  c.addSpacer(8);
  texto(c, rotulo, 13, BRANCO);
  c.addSpacer();
}

function linhaDoItem(w, i, altura) {
  const l = cartao(w, LARGURA - 32, altura);
  l.centerAlignContent();
  l.setPadding(0, 10, 0, 12);
  simbolo(l, i.icone, i.cor, 30);
  l.addSpacer(10);
  const meio = l.addStack();
  meio.layoutVertically();
  texto(meio, i.nome, 14, BRANCO, true);
  texto(meio, i.detalhe, 11, SUAVE);
  l.addSpacer(6);
  l.addSpacer();
  if (i.lado) texto(l, i.lado, 12, i.cor, true);
}

// cartão em pé: título, número grande e o primeiro da fila
function resumo(pilha, largura, altura, valor, rotulo, icone, corDoTotal, primeiro, vazio) {
  const c = cartao(pilha, largura, altura);
  c.layoutVertically();
  c.setPadding(10, 12, 10, 12);
  const viva = valor ? corDoTotal : MENTA;
  const topo = c.addStack();
  topo.centerAlignContent();
  texto(topo, rotulo, 12, SUAVE, true);
  topo.addSpacer();
  simbolo(topo, icone, viva, 24);
  c.addSpacer();
  texto(c, valor, 36, viva, true);
  texto(c, primeiro ? primeiro.nome : vazio, 13, BRANCO, true);
  texto(c, primeiro ? primeiro.lado + " · " + primeiro.detalhe : "Nada pendente", 11, SUAVE);
}

function montar(r) {
  const w = new ListWidget();
  w.url = URLScheme.forRunningScript();
  w.refreshAfterDate = new Date(Date.now() + 900000);
  if (!NA_TELA_BLOQUEADA) {
    const fundo = new LinearGradient();
    fundo.colors = [new Color("#0B6B53"), new Color("#003E30"), new Color("#00231B")];
    fundo.locations = [0, 0.55, 1];
    fundo.startPoint = new Point(0, 0);
    fundo.endPoint = new Point(1, 1);
    w.backgroundGradient = fundo;
  }
  if (r.aviso) {
    const t = w.addText(r.aviso);
    t.font = Font.systemFont(13);
    if (!NA_TELA_BLOQUEADA) t.textColor = BRANCO;
    return w;
  }
  const p = r.dados.pedidos;
  const c = r.dados.cancelados;

  // na tela bloqueada, só os totais: nenhum nome de cliente
  if (FAMILIA === "accessoryInline") {
    w.addText(p.total + " aguardando · " + c.total + " cancelados");
    return w;
  }
  if (FAMILIA === "accessoryCircular") {
    w.addAccessoryWidgetBackground = true;
    const n = w.addText(String(p.total));
    n.font = Font.boldSystemFont(24);
    n.centerAlignText();
    const l = w.addText("pedidos");
    l.font = Font.systemFont(9);
    l.centerAlignText();
    return w;
  }
  if (FAMILIA === "accessoryRectangular") {
    texto(w, "Equipe", 13, null, true);
    texto(w, p.total + " aguardando resposta", 13);
    texto(w, c.total + (c.total === 1 ? " cancelado" : " cancelados"), 13);
    return w;
  }

  const primeiroP = p.total ? dePedido(p.itens[0]) : null;
  const primeiroC = c.total ? deCancelado(c.itens[0]) : null;
  if (FAMILIA === "small") {
    w.setPadding(12, 12, 12, 12);
    const lado = ALTURA_MEDIA - 24;
    const metade = (lado - 8) / 2;
    total(w, lado, metade, p.total, "Aguardam", AMBAR);
    w.addSpacer(8);
    total(w, lado, metade, c.total, "Cancelados", CORAL);
  } else if (FAMILIA === "medium") {
    w.setPadding(12, 12, 12, 12);
    const linha = w.addStack();
    const largura = (LARGURA - 32) / 2;
    resumo(linha, largura, ALTURA_MEDIA - 24, p.total, "Aguardando", "clock.fill", AMBAR, primeiroP, "Equipe em dia");
    linha.addSpacer(8);
    resumo(linha, largura, ALTURA_MEDIA - 24, c.total, "Cancelados", "xmark", CORAL, primeiroC, "Últimos 3 dias");
  } else {
    w.setPadding(16, 16, 16, 16);
    cabecalho(w, r);
    w.addSpacer(10);
    const linha = w.addStack();
    const largura = (LARGURA - 40) / 2;
    total(linha, largura, 56, p.total, "Aguardando", AMBAR);
    linha.addSpacer(8);
    total(linha, largura, 56, c.total, "Cancelados", CORAL);
    const itens = escolher(p, c, 4);
    const sobra = ALTURA_GRANDE - 32 - 22 - 10 - 56;
    const altura = Math.min(62, Math.floor(sobra / itens.length) - 6);
    for (const i of itens) {
      w.addSpacer(6);
      linhaDoItem(w, i, altura);
    }
  }
  return w;
}

// nomes vêm do WhatsApp dos clientes: nada deles pode virar código na página
const seguro = (s) => String(s).split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;").split('"').join("&quot;");

function secao(titulo, grupo, linhas, vazio) {
  let h = "<h2>" + titulo + "<b>" + grupo.total + "</b></h2>";
  if (!grupo.total) return h + '<div class="item"><i class="menta">✓</i><div><strong>' + vazio + "</strong></div></div>";
  for (const l of linhas) {
    h += '<div class="item"><i class="' + l.classe + '">' + (l.classe === "ambar" ? "◷" : "✕") + "</i><div><strong>" + seguro(l.nome) + "</strong><span>" + seguro(l.detalhe) + '</span></div><em class="' + l.classe + '">' + seguro(l.lado) + "</em></div>";
  }
  if (grupo.total > linhas.length) h += '<p class="mais">e mais ' + (grupo.total - linhas.length) + " no sistema</p>";
  return h;
}

// painel de tela cheia, aberto ao tocar no widget
function pagina(r) {
  const estilo = "html{background:#00231B}body{margin:0;min-height:100vh;box-sizing:border-box;padding:calc(env(safe-area-inset-top) + 64px) 20px calc(env(safe-area-inset-bottom) + 110px);font-family:-apple-system,system-ui,sans-serif;color:#fff;background:linear-gradient(160deg,#0B6B53,#003E30 45%,#00231B);-webkit-text-size-adjust:100%}"
    + "h1{font-size:30px;margin:0;letter-spacing:-.5px}.sub{margin:4px 0 22px;color:rgba(255,255,255,.66);font-size:15px}"
    + ".totais{display:flex;gap:12px}.totais div{flex:1;background:rgba(255,255,255,.1);border-radius:24px;padding:18px}.totais b{display:block;font-size:52px;line-height:1;letter-spacing:-2px}.totais span{display:block;margin-top:8px;font-size:15px}"
    + "h2{display:flex;justify-content:space-between;font-size:19px;margin:30px 4px 12px}h2 b{color:rgba(255,255,255,.66);font-weight:600}"
    + ".item{display:flex;align-items:center;gap:12px;background:rgba(255,255,255,.1);border-radius:20px;padding:14px;margin-bottom:8px}.item div{flex:1;min-width:0}.item strong{display:block;font-size:17px}.item span{display:block;margin-top:2px;font-size:14px;color:rgba(255,255,255,.66)}.item em{font-style:normal;font-weight:600;font-size:14px;white-space:nowrap}"
    + "i{flex:none;width:42px;height:42px;border-radius:50%;display:grid;place-items:center;font-style:normal;font-size:20px}.ambar{color:#FFC46B}.coral{color:#FFA196}.menta{color:#7FE3BF}i.ambar{background:rgba(255,196,107,.2)}i.coral{background:rgba(255,161,150,.2)}i.menta{background:rgba(127,227,191,.2)}"
    + ".mais{margin:10px 4px;color:rgba(255,255,255,.66);font-size:14px}.aviso{font-size:18px;line-height:1.5}"
    + ".botao{position:fixed;left:20px;right:20px;bottom:calc(env(safe-area-inset-bottom) + 20px);padding:17px;border-radius:20px;background:#fff;color:#003E30;text-align:center;font-weight:700;font-size:17px;text-decoration:none;box-shadow:0 8px 30px rgba(0,0,0,.35)}";
  const topo = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>' + estilo + "</style><body>";
  const botao = '<a class="botao" href="whatsapp://send">Abrir o WhatsApp</a>';
  if (r.aviso) return topo + '<h1>Avisos</h1><p class="aviso">' + seguro(r.aviso) + "</p></body></html>";
  const p = r.dados.pedidos;
  const c = r.dados.cancelados;
  const cartaoTotal = (n, classe, rotulo) => '<div><b class="' + (n ? classe : "menta") + '">' + n + "</b><span>" + rotulo + "</span></div>";
  return topo + "<h1>" + seguro(r.dados.clinica || "Clínica") + '</h1><p class="sub">' + (r.em ? "Sem conexão. Dados de " + espera(r.em) : "Atualizado às " + hora(Date.now())) + "</p>"
    + '<div class="totais">' + cartaoTotal(p.total, "ambar", "Aguardando") + cartaoTotal(c.total, "coral", "Cancelados") + "</div>"
    + secao("Aguardando a equipe", p, p.itens.map(dePedido), "Tudo respondido")
    + secao("Cancelados em 3 dias", c, c.itens.map(deCancelado), "Nenhum cancelamento")
    + botao + "</body></html>";
}

const resultado = await carregar();
if (NO_WIDGET) {
  Script.setWidget(montar(resultado));
} else {
  const painel = new WebView();
  painel.shouldAllowRequest = (pedido) => {
    if (!pedido.url.startsWith("whatsapp:")) return true;
    Safari.open("whatsapp://send");
    return false;
  };
  await painel.loadHTML(pagina(resultado));
  await painel.present(true);
}
Script.complete();
`;

export function montarScript(a: AcessoWidget): string {
  const constante = (nome: string, valor: string) => `const ${nome} = ${JSON.stringify(valor)};`;
  return [
    "// Aura Clínica: avisos da equipe. Não compartilhe este código.",
    constante("ENDERECO", a.url.replace(/\/+$/, "")),
    constante("CHAVE", a.chavePublica),
    constante("CODIGO", a.codigo),
    CORPO.trim(),
  ].join("\n");
}

export const NOME_ARQUIVO = "Aura Clinica.scriptable";
export const LINK_SCRIPTABLE = "https://apps.apple.com/br/app/scriptable/id1405459188";

/** Formato de importação do Scriptable: abrir o arquivo no iPhone já cria o script. */
export const montarArquivo = (script: string) =>
  JSON.stringify({ always_run_in_app: false, icon: { color: "teal", glyph: "heartbeat" }, name: "Aura Clinica", script, share_sheet_inputs: [] });

export const INSTRUCOES = `📱 *Widget da clínica no iPhone*

1. Instale o app gratuito *Scriptable*, da App Store.
2. Segure a próxima mensagem e toque em *Copiar*.
3. Abra o Scriptable, toque em *+*, cole o código e toque em *Done*.
4. Na tela inicial, segure um espaço vazio, toque em *Editar > Adicionar Widget* e escolha *Scriptable*.
5. Escolha o tamanho grande, segure o widget, toque em *Editar Widget* e, em *Script*, escolha o que você criou.

Já usa o widget? Abra o script antigo no Scriptable, apague tudo e cole o novo no lugar.

Não encaminhe a próxima mensagem: ela dá acesso aos avisos da clínica.`;
