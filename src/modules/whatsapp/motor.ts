import "server-only";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import * as aparelho from "./aparelho";
import { tipoDoErro } from "./erros";
import { faltaTabela, type Pedido, type Resultado } from "./fila";

/** Lado do computador ligado: atende os pedidos das telas da Vercel e publica a situação da conexão. */
type Linha = { id: string; clinica_id: string; dados_cifrados: string };

const ATIVO_MS = 1000;
const PARADO_MS = 3000;
const SEM_TABELA_MS = 60_000;
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function executar(clinicaId: string, p: Pedido): Promise<unknown> {
  switch (p.acao) {
    case "conectar": return aparelho.conectar(clinicaId, p.telefone);
    case "desconectar": return aparelho.desconectar(clinicaId);
    case "enviarTexto": return aparelho.enviarTexto(clinicaId, p.destino, p.texto, p.opcoes);
    case "enviarArquivo": {
      const { lerGuardado } = await import("@/modules/conversas/midia");
      const { caminho, ...resto } = p.arquivo;
      if (!caminho.startsWith(`${clinicaId}/`)) throw new Error("arquivo de outra clínica");
      return aparelho.enviarArquivo(clinicaId, p.destino, { ...resto, dados: await lerGuardado(caminho) }, p.opcoes);
    }
    case "editar": return aparelho.editarNoWhatsapp(clinicaId, p.destino, p.id, p.texto);
    case "apagar": return aparelho.apagarNoWhatsapp(clinicaId, p.destino, p.ids);
    case "reagir": return aparelho.reagirNoWhatsapp(clinicaId, p.destino, p.id, p.minha, p.emoji);
    case "marcarLidas": return aparelho.marcarLidasNoWhatsapp(clinicaId, p.jid, p.ids);
    case "guardarMidia": return (await import("@/modules/conversas/midia")).guardarPorId(clinicaId, p.mensagemId);
    default: throw new Error("pedido desconhecido");
  }
}

async function atender(l: Linha): Promise<void> {
  let r: Resultado;
  try {
    r = { ok: true, valor: (await executar(l.clinica_id, JSON.parse(decifrar(l.dados_cifrados)) as Pedido)) ?? null };
  } catch (e) {
    const tipo = tipoDoErro(e);
    if (tipo === "outro") console.error("[motor]", e instanceof Error ? e.message.slice(0, 200) : "erro");
    r = { ok: false, tipo, erro: tipo === "outro" ? "Não foi possível concluir no computador do WhatsApp." : (e as Error).message };
  }
  const campos = { status: "feito", resultado_cifrado: cifrar(JSON.stringify(r)) };
  for (const espera of [0, 1000, 3000]) {
    if (espera) await dormir(espera);
    const { error } = await criarClienteAdmin().from("whatsapp_pedidos").update(campos).eq("id", l.id);
    if (!error) return;
  }
}

/** Grava só o que mudou. O QR code dá acesso ao número: vai cifrado e some ao conectar. */
const publicadas = new Map<string, string>();
async function publicar(): Promise<boolean> {
  let conectando = false;
  for (const clinicaId of new Set([...aparelho.clinicasAbertas(), ...publicadas.keys()])) {
    const s = aparelho.situacao(clinicaId);
    conectando ||= s.status === "conectando";
    const agora = JSON.stringify(s);
    if (publicadas.get(clinicaId) === agora) continue;
    const { error } = await criarClienteAdmin().from("whatsapp_situacao").upsert({ clinica_id: clinicaId, dados_cifrados: cifrar(agora) });
    if (error) throw new Error(error.message);
    publicadas.set(clinicaId, agora);
  }
  return conectando;
}

let limpo = false;
let ultimoPedido = 0;
/** Uma volta. Devolve quanto esperar até a próxima. */
export async function rodada(): Promise<number> {
  const admin = criarClienteAdmin();
  const { data, error } = await admin.rpc("whatsapp_pedidos_reservar", { p_limite: 5 });
  if (error) {
    if (faltaTabela(error.message)) return SEM_TABELA_MS; // sem a atualização 0033 o sistema segue como antes
    throw new Error(error.message);
  }
  if (!limpo) {
    // o que sobrou da última vez que o sistema esteve ligado já não vale
    const r = await admin.from("whatsapp_situacao").delete().not("clinica_id", "is", null);
    if (r.error) throw new Error(r.error.message);
    limpo = true;
  }
  const linhas = (data ?? []) as Linha[];
  if (linhas.length) ultimoPedido = Date.now();
  for (const l of linhas) void atender(l); // um envio demorado não segura os outros
  const conectando = await publicar();
  return conectando || Date.now() - ultimoPedido < 120_000 ? ATIVO_MS : PARADO_MS;
}
