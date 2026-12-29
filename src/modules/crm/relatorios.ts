import { ehDataValida, hojeLocal, somarDias } from "@/modules/agenda/tempo";

export type LinhaConfirmacao = {
  servico: string;
  profissional: string;
  total: number;
  confirmados: number;
  concluidos: number;
  faltas: number;
  cancelados: number;
};

/** Período do relatório: valida as datas da URL e usa os últimos 30 dias (no fuso da clínica) como padrão. */
export function periodoDoRelatorio(de: string | undefined, ate: string | undefined, tz: string): { de: string; ate: string } {
  const hoje = hojeLocal(tz);
  let a = ehDataValida(ate) ? ate : hoje;
  let d = ehDataValida(de) ? de : somarDias(a, -29);
  if (d > a) [d, a] = [a, d];
  if (a > somarDias(d, 366)) a = somarDias(d, 366); // limita a 1 ano
  return { de: d, ate: a };
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

/** Taxas: confirmação sobre o total; falta sobre os já encerrados (concluídos + faltas); cancelamento sobre o total. */
export function taxas(l: Pick<LinhaConfirmacao, "total" | "confirmados" | "concluidos" | "faltas" | "cancelados">) {
  return {
    confirmacao: pct(l.confirmados, l.total),
    falta: pct(l.faltas, l.concluidos + l.faltas),
    cancelamento: pct(l.cancelados, l.total),
  };
}

export function somar(linhas: LinhaConfirmacao[]) {
  return linhas.reduce(
    (t, l) => ({ total: t.total + l.total, confirmados: t.confirmados + l.confirmados, concluidos: t.concluidos + l.concluidos, faltas: t.faltas + l.faltas, cancelados: t.cancelados + l.cancelados }),
    { total: 0, confirmados: 0, concluidos: 0, faltas: 0, cancelados: 0 },
  );
}

export const formatarPct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1).replace(".", ",")}%`);
