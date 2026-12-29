import "server-only";
import { z } from "zod";
import { decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteServidor } from "@/lib/supabase/server";
import type { Citada } from "@/modules/whatsapp/conexao";

/** Mensagem da mesma conversa que pode ser citada; undefined quando não existe ou não está no WhatsApp. */
export async function citavel(conversaId: string, mensagemId: unknown): Promise<(Citada & { mensagemId: string }) | undefined> {
  const id = z.uuid().safeParse(mensagemId);
  if (!id.success) return undefined;
  const { data } = await (await criarClienteServidor()).from("mensagens").select("id, autor, provedor_id, texto_cifrado").eq("id", id.data).eq("conversa_id", conversaId).maybeSingle();
  if (!data?.provedor_id) return undefined;
  return { mensagemId: data.id, id: data.provedor_id, minha: data.autor !== "cliente", texto: decifrar(data.texto_cifrado).slice(0, 1000) };
}
