import { describe, expect, it } from "vitest";
import { clienteSchema, consentimentoSchema, lerFormCliente, sanitizarBusca } from "@/modules/clientes/schema";
import { profissionalSchema } from "@/modules/profissionais/schema";
import { lerFormServico, servicoSchema, sinalDe } from "@/modules/servicos/schema";

function form(campos: Record<string, string | string[]>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(campos)) (Array.isArray(v) ? v : [v]).forEach((x) => fd.append(k, x));
  return fd;
}

describe("schema de cliente", () => {
  const base = { nome: "Maria Silva", telefone: "(11) 99999-0001", email: "", cpf: "", data_nascimento: "", origem: "", status: "lead", tags: [] };

  it("normaliza telefone, e-mail e campos vazios", () => {
    const r = clienteSchema.parse({ ...base, email: " MARIA@Exemplo.com ", cpf: "529.982.247-25", data_nascimento: "1990-05-20" });
    expect(r).toMatchObject({ telefone: "+5511999990001", email: "maria@exemplo.com", cpf: "52998224725", data_nascimento: "1990-05-20", origem: null });
  });

  it("recusa telefone, CPF, e-mail e datas inválidas, com mensagens em português", () => {
    const r = clienteSchema.safeParse({ ...base, telefone: "123", cpf: "111.111.111-11", email: "x", data_nascimento: "2999-01-01" });
    expect(r.success).toBe(false);
    if (!r.success) {
      const msgs = r.error.issues.map((i) => i.message);
      expect(msgs).toEqual(expect.arrayContaining(["Telefone inválido (use DDD + número)", "CPF inválido", "E-mail inválido", "Data fora do intervalo permitido"]));
    }
  });

  it("recusa status desconhecido e tags que não são UUID", () => {
    expect(clienteSchema.safeParse({ ...base, status: "vip" }).success).toBe(false);
    expect(clienteSchema.safeParse({ ...base, tags: ["abc"] }).success).toBe(false);
  });

  it("lerFormCliente lê tags múltiplas", () => {
    const fd = form({ nome: "A", telefone: "1", tags: ["a", "b"] });
    expect(lerFormCliente(fd).tags).toEqual(["a", "b"]);
  });

  it("valida consentimento", () => {
    expect(consentimentoSchema.parse({ tipo: "marketing", concedido: "nao", canal: "painel" })).toEqual({ tipo: "marketing", concedido: false, canal: "painel" });
    expect(consentimentoSchema.safeParse({ tipo: "outro", concedido: "sim", canal: "painel" }).success).toBe(false);
  });

  it("sanitiza busca contra caracteres de filtro do PostgREST", () => {
    expect(sanitizarBusca("ana,nome.eq.x),(senha")).not.toMatch(/[,()]/);
    expect(sanitizarBusca("100%*")).toBe("100");
  });
});

describe("schema de serviço", () => {
  const ok = { nome: "Limpeza", duracao_min: "45", preco: "200,00", intervalo_apos_min: "10" };

  it("converte preço em centavos e aceita serviço sem sinal", () => {
    const r = servicoSchema.parse(lerFormServico(form(ok)));
    expect(r).toMatchObject({ preco: 20000, duracao_min: 45, exige_sinal: false, ativo: false, profissionais: [] });
  });

  it("exige tipo e valor do sinal quando marcado", () => {
    const r = servicoSchema.safeParse(lerFormServico(form({ ...ok, exige_sinal: "on" })));
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => i.path[0])).toEqual(["sinal_tipo"]);
    const r2 = servicoSchema.safeParse(lerFormServico(form({ ...ok, exige_sinal: "on", sinal_tipo: "valor" })));
    expect(r2.success).toBe(false);
    if (!r2.success) expect(r2.error.issues.map((i) => i.path[0])).toEqual(["sinal_valor"]);
  });

  it("limita sinal percentual a 100 e sinal em valor ao preço", () => {
    expect(servicoSchema.safeParse(lerFormServico(form({ ...ok, exige_sinal: "on", sinal_tipo: "percentual", sinal_valor: "120" }))).success).toBe(false);
    expect(servicoSchema.safeParse(lerFormServico(form({ ...ok, exige_sinal: "on", sinal_tipo: "valor", sinal_valor: "250" }))).success).toBe(false);
    expect(servicoSchema.safeParse(lerFormServico(form({ ...ok, exige_sinal: "on", sinal_tipo: "valor", sinal_valor: "50,00" }))).success).toBe(true);
  });

  it("sinal percentual aceita decimais (12,5 e 12.5) e sinal em valor vira centavos", () => {
    expect(sinalDe({ sinal_tipo: "percentual", sinal_valor: "12,5" })).toEqual({ sinal_percentual: 12.5, sinal_centavos: null });
    expect(sinalDe({ sinal_tipo: "percentual", sinal_valor: "12.5" })).toEqual({ sinal_percentual: 12.5, sinal_centavos: null });
    expect(sinalDe({ sinal_tipo: "valor", sinal_valor: "1.250,00" })).toEqual({ sinal_percentual: null, sinal_centavos: 125000 });
    expect(sinalDe({ sinal_tipo: null, sinal_valor: "10" })).toEqual({ sinal_percentual: null, sinal_centavos: null });
  });

  it("recusa duração menor que 5 min e preço inválido", () => {
    expect(servicoSchema.safeParse(lerFormServico(form({ ...ok, duracao_min: "2" }))).success).toBe(false);
    expect(servicoSchema.safeParse(lerFormServico(form({ ...ok, preco: "abc" }))).success).toBe(false);
  });
});

describe("schema de profissional", () => {
  const ok = { nome: "Dra. Ana", especialidade: "", registro_conselho: "", cor: "#3b82f6", comissao_percentual: "35,5", usuario_id: "", ativo: true };
  it("aceita comissão com vírgula e converte vazios em null", () => {
    expect(profissionalSchema.parse(ok)).toMatchObject({ comissao_percentual: 35.5, especialidade: null, usuario_id: null });
  });
  it("recusa comissão acima de 100 e cor inválida", () => {
    expect(profissionalSchema.safeParse({ ...ok, comissao_percentual: "101" }).success).toBe(false);
    expect(profissionalSchema.safeParse({ ...ok, cor: "azul" }).success).toBe(false);
  });
});
