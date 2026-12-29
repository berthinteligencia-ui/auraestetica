import "server-only";
import { mensagemErroBanco } from "@/lib/acoes";
import { cifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { criarClienteServidor } from "@/lib/supabase/server";
import { ErroWhatsapp, enviarArquivo, enviarTexto, type Citada } from "@/modules/whatsapp/conexao";
import type { TipoArquivo } from "./arquivo";
import { comEtiqueta } from "./etiqueta";
import { guardarEnviado } from "./midia";

type Remetente = { clinicaId: string; nome: string };
export type Extras = { resposta?: Citada & { mensagemId: string }; encaminhada?: boolean };
export type ResultadoEnvio = { ok: boolean; erro?: string; recusado?: boolean };

/** Registra a mensagem da equipe (o banco valida papel e clínica), envia e anota o resultado. */
async function registrarEEnviar(id: string, texto: string, extras: Extras, enviar: (destino: string, mensagemId: string) => Promise<{ id: string | null; outros: (string | null)[] }>): Promise<ResultadoEnvio> {
  const supabase = await criarClienteServidor();
  const { data: mensagemId, error } = await supabase.rpc("conversa_responder", { p_id: id, p_texto_cifrado: cifrar(texto) });
  if (error) return { ok: false, erro: mensagemErroBanco(error), recusado: true };
  const admin = criarClienteAdmin();
  try {
    const { data: c, error: e } = await supabase.from("conversas").select("jid, clientes(telefone_e164)").eq("id", id).single();
    if (e) throw new Error(e.message);
    const { jid, clientes } = c as unknown as { jid: string | null; clientes: { telefone_e164: string } };
    const r = await enviar(jid ?? clientes.telefone_e164, mensagemId as string);
    // antes da migration 0024 a função não existe: a mensagem segue sem estes dados
    await admin.rpc("mensagem_anotar", { p_id: mensagemId, p_extras: r.outros.filter(Boolean), p_resposta: extras.resposta?.mensagemId ?? null, p_encaminhada: Boolean(extras.encaminhada) });
    await admin.rpc("mensagem_marcar", { p_id: mensagemId, p_ok: true, p_provedor_id: r.id });
    return { ok: true };
  } catch (e) {
    if (!(e instanceof ErroWhatsapp)) console.error("[conversas] enviar:", e instanceof Error ? e.message : "erro");
    const erro = e instanceof ErroWhatsapp ? e.message : "Não foi possível enviar a mensagem.";
    await admin.rpc("mensagem_marcar", { p_id: mensagemId, p_ok: false, p_erro: erro });
    return { ok: false, erro };
  }
}

export function enviarTextoDaEquipe(p: Remetente, id: string, texto: string, extras: Extras = {}): Promise<ResultadoEnvio> {
  return registrarEEnviar(id, texto, extras, async (destino) => ({
    id: await enviarTexto(p.clinicaId, destino, comEtiqueta(p.nome, texto), { citar: extras.resposta, encaminhada: extras.encaminhada }),
    outros: [],
  }));
}

export function enviarArquivoDaEquipe(p: Remetente, id: string, a: { dados: Buffer; tipo: TipoArquivo; nome: string; legenda: string }, extras: Extras = {}): Promise<ResultadoEnvio> {
  const { tipo, dados, nome, legenda } = a;
  const descricao = `[${tipo.classe}]${nome ? ` ${nome}` : ""}${legenda ? `${nome ? "\n" : " "}${legenda}` : ""}`;
  return registrarEEnviar(id, descricao, extras, async (destino, mensagemId) => {
    const caminho = await guardarEnviado({ id: mensagemId, clinica_id: p.clinicaId, conversa_id: id }, tipo.mime, dados);
    const opcoes = { citar: extras.resposta, encaminhada: extras.encaminhada };
    // áudio não aceita legenda: o nome de quem envia (e o texto) vai em uma mensagem antes
    const outros = tipo.classe === "áudio" ? [await enviarTexto(p.clinicaId, destino, comEtiqueta(p.nome, legenda || "Enviou um áudio."))] : [];
    return { id: await enviarArquivo(p.clinicaId, destino, { ...tipo, dados, caminho, nome, legenda: comEtiqueta(p.nome, legenda).trim() }, opcoes), outros };
  });
}
