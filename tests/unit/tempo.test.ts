import { describe, expect, it } from "vitest";
import {
  diasDoCalendarioMes,
  ehDataValida,
  hhmmParaMinutos,
  inicioDaSemana,
  localParaDate,
  minutosParaHhmm,
  partesLocais,
  somarDias,
  somarMeses,
} from "@/modules/agenda/tempo";

const SP = "America/Sao_Paulo";

describe("fuso da clínica", () => {
  it("converte data/hora locais em instante UTC (Brasília = UTC-3)", () => {
    expect(localParaDate("2030-03-04", "09:00", SP).toISOString()).toBe("2030-03-04T12:00:00.000Z");
    expect(localParaDate("2030-03-04", "23:30", SP).toISOString()).toBe("2030-03-05T02:30:00.000Z");
  });

  it("respeita outros fusos (Manaus = UTC-4, Rio Branco = UTC-5)", () => {
    expect(localParaDate("2030-03-04", "09:00", "America/Manaus").toISOString()).toBe("2030-03-04T13:00:00.000Z");
    expect(localParaDate("2030-03-04", "09:00", "America/Rio_Branco").toISOString()).toBe("2030-03-04T14:00:00.000Z");
  });

  it("ida e volta: partesLocais(localParaDate(x)) == x", () => {
    for (const [d, h] of [["2030-01-01", "00:00"], ["2030-06-15", "12:45"], ["2030-12-31", "23:59"]]) {
      const p = partesLocais(localParaDate(d, h, SP), SP);
      expect([p.data, p.hhmm]).toEqual([d, h]);
    }
  });

  it("partesLocais usa o fuso da clínica, não o do servidor (virada de dia)", () => {
    const p = partesLocais("2030-03-05T01:30:00Z", SP); // 22:30 de 04/03 em Brasília
    expect(p).toEqual({ data: "2030-03-04", hhmm: "22:30", dow: 1, minutos: 22 * 60 + 30 });
  });

  it("horário de verão de um fuso com DST (America/New_York) fica correto", () => {
    expect(localParaDate("2030-07-01", "09:00", "America/New_York").toISOString()).toBe("2030-07-01T13:00:00.000Z");
    expect(localParaDate("2030-01-15", "09:00", "America/New_York").toISOString()).toBe("2030-01-15T14:00:00.000Z");
  });
});

describe("datas", () => {
  it("valida formato e existência", () => {
    expect(ehDataValida("2030-02-28")).toBe(true);
    expect(ehDataValida("2030-02-30")).toBe(false);
    expect(ehDataValida("30/02/2030")).toBe(false);
    expect(ehDataValida(undefined)).toBe(false);
  });
  it("soma dias e meses atravessando virada de mês/ano", () => {
    expect(somarDias("2030-12-31", 1)).toBe("2031-01-01");
    expect(somarDias("2030-03-01", -1)).toBe("2030-02-28");
    expect(somarMeses("2030-12-15", 1)).toBe("2031-01-01");
    expect(somarMeses("2030-01-31", -1)).toBe("2029-12-01");
  });
  it("semana começa na segunda", () => {
    expect(inicioDaSemana("2030-03-04")).toBe("2030-03-04"); // segunda
    expect(inicioDaSemana("2030-03-10")).toBe("2030-03-04"); // domingo
  });
  it("calendário do mês traz semanas completas", () => {
    const dias = diasDoCalendarioMes("2030-03-15");
    expect(dias.length % 7).toBe(0);
    expect(dias[0]).toBe("2030-02-25");
    expect(dias.at(-1)).toBe("2030-03-31");
  });
  it("converte hh:mm <-> minutos", () => {
    expect(hhmmParaMinutos("09:30")).toBe(570);
    expect(minutosParaHhmm(570)).toBe("09:30");
  });
});
