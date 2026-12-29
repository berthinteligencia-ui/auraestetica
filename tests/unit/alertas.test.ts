import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), enviar: vi.fn(), marcar: vi.fn() }));
const ErroNumero = vi.hoisted(() => class extends Error {});
vi.mock("@/modules/whatsapp/conexao", () => ({ enviarTextoComEspera: m.enviar, ErroNumero }));
vi.mock("@/lib/supabase/admin", () => ({
  criarClienteAdmin: () => ({ rpc: m.rpc, from: () => ({ update: (v: unknown) => ({ eq: async (_: string, id: string) => (m.marcar(id, v), { error: null }) }) }) }),
}));

import { processarAlertas } from "@/modules/alertas/runner";
import { montarPedido, textoDoAviso, type Aviso } from "@/modules/alertas/utils";

const base: Aviso = { tipo: "agendamento", cliente: "Ana", cliente_telefone: "+5573999990001", servico: "Limpeza", profissional: "Dra. A", inicio: "2027-01-10T13:00:00Z", situacao: "pre_agendado", motivo: null, fuso: "America/Sao_Paulo" };

describe("texto do aviso", () => {
  it("traz cliente, serviço, horário no fuso da clínica e situação", () => {
    const t = textoDoAviso(base);
    for (const parte of ["Novo agendamento", "*Nome:* Ana", "*Telefone:* (73) 99999-0001", "*Tratamento:* Limpeza", "*Profissional:* Dra. A", "10:00", "aguardando confirmação"]) expect(t).toContain(parte);
  });
  it("traduz o motivo do cancelamento e mostra o pedido que espera a equipe", () => {
    expect(textoDoAviso({ ...base, tipo: "cancelamento", motivo: "cancelado_pelo_cliente" })).toContain("o cliente cancelou");
    const t = textoDoAviso({ ...base, tipo: "atendimento", servico: null, inicio: null, motivo: montarPedido({ tratamento: "Botox", descricao: "Quer botox na quinta à tarde", duvidas: "Qual\no valor?" }) });
    for (const x of ["*Tratamento:* Botox", "*Dúvidas:* Qual o valor?", "Este horário está vago?"]) expect(t).toContain(x);
    expect(textoDoAviso({ ...base, tipo: "atendimento", servico: null, motivo: "O assistente teve um problema técnico." })).toContain("*Descrição:* O assistente");
    expect(montarPedido({ tratamento: "x".repeat(500), descricao: "y".repeat(500), duvidas: "z".repeat(500) }).length).toBeLessThanOrEqual(300);
    expect(t).toContain("Quer botox na quinta à tarde");
    expect(t).not.toContain("Quando:");
  });
});

describe("envio dos avisos", () => {
  beforeEach(() => vi.clearAllMocks());
  it("marca enviado e falhou, um sem atrapalhar o outro", async () => {
    vi.useFakeTimers();
    m.rpc.mockResolvedValue({ data: [{ ...base, id: "1", clinica_id: "c", destino: "+5511" }, { ...base, id: "2", clinica_id: "c", destino: "+5522" }], error: null });
    m.enviar.mockRejectedValueOnce(new ErroNumero("sem WhatsApp")).mockResolvedValueOnce("w");
    const p = processarAlertas();
    await vi.runAllTimersAsync();
    expect(await p).toBe(1);
    expect(m.marcar.mock.calls).toEqual([["1", { status: "falhou", erro: "sem WhatsApp" }], ["2", { provedor_id: "w" }], ["2", { status: "enviado", erro: null }]]);
    vi.useRealTimers();
  });
  it("queda da conexão devolve o aviso à fila, com limite de tentativas", async () => {
    m.rpc.mockResolvedValue({ data: [{ ...base, id: "3", clinica_id: "c", destino: "+5511" }], error: null });
    m.enviar.mockRejectedValue(new Error("caiu"));
    for (let i = 0; i < 10; i++) await processarAlertas();
    const estados = m.marcar.mock.calls.map((x) => (x[1] as { status: string }).status);
    expect(estados).toEqual([...Array(9).fill("pendente"), "falhou"]);
  });
  it("antes da migration não faz nada nem acusa erro", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "Could not find the function public.alertas_reservar in the schema cache" } });
    expect(await processarAlertas()).toBe(0);
  });
});
