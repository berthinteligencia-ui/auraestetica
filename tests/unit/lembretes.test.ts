import { describe, expect, it } from "vitest";
import {
  formatarDataHora,
  formatarEndereco,
  interpretarResposta,
  renderizarModelo,
  textoDeConfirmacao,
  variantesTelefoneBR,
  variaveisDesconhecidas,
} from "@/modules/lembretes/utils";

describe("renderizarModelo", () => {
  it("troca variáveis, apaga as vazias e enxuga linhas em branco", () => {
    const t = renderizarModelo("Olá, {nome_cliente}!\n{servico} às {hora}\n{orientacoes_preparo}\n\n\n\nLink: {link_pagamento}", {
      nome_cliente: "Ana",
      servico: "Limpeza",
      hora: "14:30",
      orientacoes_preparo: null,
      link_pagamento: "",
    });
    expect(t).toBe("Olá, Ana!\nLimpeza às 14:30\n\nLink:");
  });
  it("mantém variável desconhecida e a identifica", () => {
    expect(renderizarModelo("Oi {nome_cliente} {xpto}", { nome_cliente: "Ana" })).toBe("Oi Ana {xpto}");
    expect(variaveisDesconhecidas("{nome_cliente} {xpto} {xpto} {data}")).toEqual(["xpto"]);
  });
  it("não executa nada com valores maliciosos (texto puro)", () => {
    expect(renderizarModelo("{nome_cliente}", { nome_cliente: "$&{servico}" })).toBe("$&{servico}");
  });
});

describe("formatação", () => {
  it("endereço e data/hora no fuso da clínica", () => {
    expect(formatarEndereco({ logradouro: "Rua das Flores", numero: "100", bairro: "Centro", cidade: "São Paulo", uf: "SP" })).toBe("Rua das Flores, 100 - Centro - São Paulo/SP");
    expect(formatarEndereco(null)).toBe("");
    const q = formatarDataHora("2030-05-10T17:30:00Z", "America/Sao_Paulo"); // 14:30 em Brasília
    expect(q.hora).toBe("14:30");
    expect(q.data).toMatch(/sexta-feira, 10\/05/);
  });
});

describe("interpretarResposta", () => {
  it.each([
    ["1", { acao: "confirmar", nota: 1 }],
    [" Sim! ", { acao: "confirmar" }],
    ["CONFIRMO", { acao: "confirmar" }],
    ["2", { acao: "remarcar", nota: 2 }],
    ["Remarcar.", { acao: "remarcar" }],
    ["3", { acao: "cancelar", nota: 3 }],
    ["cancelar 😕", { acao: "cancelar" }],
    ["sair", { acao: "sair" }],
    ["9", { nota: 9 }],
    ["10", { nota: 10 }],
    ["0", { nota: 0 }],
  ])("%j", (entrada, esperado) => expect(interpretarResposta(entrada)).toEqual(esperado));

  it("recusa frases livres, números fora de faixa e mensagens longas", () => {
    for (const t of ["não sei se posso ir", "talvez", "11", "-1", "1 2 3", "oi", "", "x".repeat(60)]) expect(interpretarResposta(t)).toBeNull();
  });
});

describe("variantesTelefoneBR", () => {
  it("considera o 9º dígito ausente ou presente", () => {
    expect(variantesTelefoneBR("551187654321").sort()).toEqual(["+551187654321", "+5511987654321"].sort());
    expect(variantesTelefoneBR("5511987654321").sort()).toEqual(["+551187654321", "+5511987654321"].sort());
  });
  it("não inventa variantes para fixos nem para outros países", () => {
    expect(variantesTelefoneBR("551132221111")).toEqual(["+551132221111"]);
    expect(variantesTelefoneBR("14155550123")).toEqual(["+14155550123"]);
  });
});

describe("textoDeConfirmacao", () => {
  it("responde só aos resultados que merecem resposta", () => {
    expect(textoDeConfirmacao("confirmado", { data: "sexta-feira, 10/05", hora: "14:30" })).toContain("14:30");
    expect(textoDeConfirmacao("sinal_pendente")).toContain("sinal");
    expect(textoDeConfirmacao("cliente_nao_encontrado")).toBeNull();
    expect(textoDeConfirmacao("sem_lembrete")).toBeNull();
  });
});
