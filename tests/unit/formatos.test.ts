import { describe, expect, it } from "vitest";
import { cpfValido, formatarCpf, mascararCpf } from "@/lib/formatos/cpf";
import { centavosParaReais, formatarBRL, reaisParaCentavos } from "@/lib/formatos/dinheiro";
import { formatarTelefone, normalizarTelefone } from "@/lib/formatos/telefone";

describe("CPF", () => {
  it("valida CPFs reais e recusa inválidos", () => {
    expect(cpfValido("529.982.247-25")).toBe(true);
    expect(cpfValido("52998224725")).toBe(true);
    expect(cpfValido("529.982.247-24")).toBe(false);
    expect(cpfValido("111.111.111-11")).toBe(false);
    expect(cpfValido("123")).toBe(false);
    expect(cpfValido("")).toBe(false);
  });
  it("formata e mascara", () => {
    expect(formatarCpf("52998224725")).toBe("529.982.247-25");
    expect(mascararCpf("52998224725")).toBe("***.982.247-**");
  });
});

describe("telefone E.164", () => {
  it.each([
    ["(11) 99999-0001", "+5511999990001"],
    ["11999990001", "+5511999990001"],
    ["+55 11 99999-0001", "+5511999990001"],
    ["5511999990001", "+5511999990001"],
    ["(21) 3333-4444", "+552133334444"],
    ["+1 415 555 0100", "+14155550100"],
  ])("normaliza %s", (entrada, esperado) => {
    expect(normalizarTelefone(entrada)).toBe(esperado);
  });
  it.each(["", "abc", "999", "(00) 99999-0001", "(11) 89999-0001", "+1 12"])("recusa %s", (entrada) => {
    expect(normalizarTelefone(entrada)).toBeNull();
  });
  it("formata para exibição", () => {
    expect(formatarTelefone("+5511999990001")).toBe("(11) 99999-0001");
    expect(formatarTelefone("+552133334444")).toBe("(21) 3333-4444");
  });
});

describe("dinheiro", () => {
  it("converte reais em centavos", () => {
    expect(reaisParaCentavos("150")).toBe(15000);
    expect(reaisParaCentavos("R$ 1.234,56")).toBe(123456);
    expect(reaisParaCentavos("49.9")).toBe(4990);
    expect(reaisParaCentavos("0,10")).toBe(10);
  });
  it("recusa entradas inválidas", () => {
    expect(reaisParaCentavos("")).toBeNull();
    expect(reaisParaCentavos("abc")).toBeNull();
    expect(reaisParaCentavos("1,234")).toBeNull();
    expect(reaisParaCentavos("-5")).toBeNull();
  });
  it("formata", () => {
    expect(centavosParaReais(123456)).toBe("1234,56");
    expect(formatarBRL(15000)).toMatch(/150,00/);
  });
});
