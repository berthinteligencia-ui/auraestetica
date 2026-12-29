import { describe, expect, it } from "vitest";
import { PROXIMOS_STATUS, lerHorarios } from "@/modules/agenda/schema";

function fd(obj: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(obj)) f.set(k, v);
  return f;
}

describe("lerHorarios", () => {
  it("lê blocos válidos e ignora dias em branco", () => {
    const { blocos, erros } = lerHorarios(fd({ d1_1_ini: "08:00", d1_1_fim: "12:00", d1_2_ini: "14:00", d1_2_fim: "18:00", d2_1_ini: "", d2_1_fim: "" }));
    expect(erros).toEqual({});
    expect(blocos).toEqual([
      { dia_semana: 1, hora_inicio: "08:00", hora_fim: "12:00" },
      { dia_semana: 1, hora_inicio: "14:00", hora_fim: "18:00" },
    ]);
  });

  it("recusa bloco incompleto, fim antes do início e horário inválido", () => {
    expect(lerHorarios(fd({ d1_1_ini: "08:00" })).erros.d1_1).toBeTruthy();
    expect(lerHorarios(fd({ d3_1_ini: "12:00", d3_1_fim: "08:00" })).erros.d3_1).toBeTruthy();
    expect(lerHorarios(fd({ d3_1_ini: "25:00", d3_1_fim: "26:00" })).erros.d3_1).toBeTruthy();
  });

  it("recusa blocos sobrepostos no mesmo dia", () => {
    const { erros } = lerHorarios(fd({ d5_1_ini: "08:00", d5_1_fim: "12:00", d5_2_ini: "11:00", d5_2_fim: "15:00" }));
    expect(erros.d5_1).toMatch(/sobrep/);
  });
});

describe("máquina de estados da agenda (espelho do banco)", () => {
  it("estados finais não têm próximos", () => {
    expect(PROXIMOS_STATUS.concluido).toEqual([]);
    expect(PROXIMOS_STATUS.cancelado).toEqual([]);
    expect(PROXIMOS_STATUS.faltou).toEqual([]);
  });
});
