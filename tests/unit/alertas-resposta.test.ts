import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), enviar: vi.fn(), cliente: null as object | null }));
vi.mock("@/lib/crypto/aesgcm", () => ({ cifrar: (t: string) => "c:" + t }));
vi.mock("@/lib/supabase/admin", () => ({ criarClienteAdmin: () => {
  const q: Record<string, unknown> = { maybeSingle: async () => ({ data: m.cliente }) };
  q.select = q.eq = () => q;
  return { rpc: m.rpc, from: () => q };
} }));
vi.mock("@/modules/whatsapp/conexao", () => ({ enviarTexto: m.enviar }));

import { tratarRespostaDaEquipe } from "@/modules/alertas/resposta";
import type { MensagemRecebida } from "@/modules/conversas/extrair";

const msg = (o: Partial<MensagemRecebida> = {}): MensagemRecebida => ({ id: "R1", jid: "1@lid", telefone: "5573999990000", doCelular: false, nome: "Rita", tipo: "texto", texto: "quinta 15h", midia: null, quando: new Date(), citada: "W1", encaminhada: false, ...o });
const atender = vi.fn();
const responde = (resultado: string, conversa_id: string | null = null) => m.rpc.mockResolvedValue({ data: [{ resultado, conversa_id }], error: null });
beforeEach(() => vi.clearAllMocks());

describe("tratarRespostaDaEquipe", () => {
  it("passa a conversa para o assistente concluir", async () => {
    responde("ok", "conv");
    expect(await tratarRespostaDaEquipe("cl", msg(), atender)).toBe(true);
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_citada: "W1", p_texto_cifrado: "c:quinta 15h" });
    expect(m.rpc.mock.calls[0][1].p_telefones).toContain("+5573999990000");
    expect(atender).toHaveBeenCalledWith("conv");
  });
  it("com dúvida sobre o cliente, orienta quem respondeu e não repassa nada", async () => {
    responde("varios");
    expect(await tratarRespostaDaEquipe("cl", msg({ citada: null }), atender)).toBe(true);
    expect(m.enviar.mock.calls[0].slice(0, 2)).toEqual(["cl", "1@lid"]);
    expect(atender).not.toHaveBeenCalled();
  });
  it("número da equipe nunca vira cliente: sem pedido em aberto, orienta uma vez só", async () => {
    responde("nao_aviso");
    const outra = msg({ telefone: "5573988887777", citada: null });
    expect(await tratarRespostaDaEquipe("cl", outra, atender)).toBe(true);
    expect(await tratarRespostaDaEquipe("cl", outra, atender)).toBe(true);
    expect(m.enviar).toHaveBeenCalledTimes(1);
    expect(atender).not.toHaveBeenCalled();
  });
  it("com o número escondido pelo WhatsApp, usa o da conversa já registrada", async () => {
    responde("ok", "conv");
    m.cliente = { clientes: { telefone_e164: "+5573999990000" } };
    expect(await tratarRespostaDaEquipe("cl", msg({ telefone: null }), atender)).toBe(true);
    expect(m.rpc.mock.calls[0][1].p_telefones).toContain("+5573999990000");
    m.cliente = null;
    expect(await tratarRespostaDaEquipe("cl", msg({ telefone: null }), atender)).toBe(false);
  });
  it("mensagem comum e banco sem a migration 0025 seguem o caminho normal", async () => {
    responde("nao_equipe");
    expect(await tratarRespostaDaEquipe("cl", msg(), atender)).toBe(false);
    m.rpc.mockResolvedValue({ data: null, error: { message: "Could not find the function in the schema cache" } });
    expect(await tratarRespostaDaEquipe("cl", msg(), atender)).toBe(false);
    expect(await tratarRespostaDaEquipe("cl", msg({ doCelular: true }), atender)).toBe(false);
    expect(m.enviar).not.toHaveBeenCalled();
  });
});
