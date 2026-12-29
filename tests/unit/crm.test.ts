import { describe, expect, it } from "vitest";
import { celulaSegura, gerarCsv, lerCsv, prepararImportacao } from "@/modules/crm/csv";
import { campanhaSchema, montarSegmento, textoDaCampanha, tagSchema } from "@/modules/crm/schema";

describe("lerCsv", () => {
  it("detecta ; e , e trata aspas, aspas duplicadas, quebra dentro do campo e BOM", () => {
    expect(lerCsv("﻿nome;telefone\r\nAna;1199\r\n")).toEqual([["nome", "telefone"], ["Ana", "1199"]]);
    expect(lerCsv('nome,obs\n"Silva, Ana","disse ""oi""\nlinha 2"\n')).toEqual([["nome", "obs"], ["Silva, Ana", 'disse "oi"\nlinha 2']]);
  });
  it("ignora linhas vazias", () => {
    expect(lerCsv("a;b\n\n;\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("defesa contra injeção de fórmula no CSV", () => {
  it.each(["=1+1", "+5511999990001", "-2+3", "@SOMA(A1)", "\tcmd", "\rcmd"])("neutraliza %j", (v) => {
    expect(celulaSegura(v).startsWith("'")).toBe(true);
  });
  it("não altera texto comum, null nem números", () => {
    expect(celulaSegura("Ana")).toBe("Ana");
    expect(celulaSegura(null)).toBe("");
    expect(celulaSegura(12)).toBe("12");
  });
  it("gerarCsv escapa separador/aspas, aplica a defesa e inclui BOM", () => {
    const csv = gerarCsv([["nome", "obs"], ["=HYPERLINK(\"x\")", 'a;b "c"']]);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csv).toContain('"a;b ""c"""');
  });
});

describe("prepararImportacao", () => {
  const ok = "nome;telefone;email;origem;data de nascimento\nAna Souza;(11) 99999-0001;ANA@x.com;Instagram;05/03/1990\n";
  it("normaliza telefone/e-mail/data e aceita aliases de cabeçalho", () => {
    const r = prepararImportacao(ok);
    expect(r.erros).toEqual([]);
    expect(r.validas).toEqual([{ linha: 2, nome: "Ana Souza", telefone: "+5511999990001", email: "ana@x.com", origem: "Instagram", data_nascimento: "1990-03-05" }]);
  });
  it("erros por linha não derrubam as demais; duplicado no arquivo é recusado", () => {
    const r = prepararImportacao("nome,celular\nA,11999990001\nBeatriz,123\nCarla,11999990002\nCarla Dois,(11) 99999-0002\n");
    expect(r.validas.map((v) => v.nome)).toEqual(["Carla"]);
    expect(r.erros.map((e) => e.linha)).toEqual([2, 3, 5]);
    expect(r.erros[2].motivo).toMatch(/repetido/);
  });
  it("datas e e-mails inválidos viram erro da linha", () => {
    const r = prepararImportacao("nome,telefone,email,nascimento\nAna Lima,11999990001,sem-arroba,\nBia Lima,11999990002,,31/02/2000\nCe Lima,11999990003,,2999-01-01\n");
    expect(r.validas).toEqual([]);
    expect(r.erros.map((e) => e.linha)).toEqual([2, 3, 4]);
  });
  it("exige colunas nome e telefone; limita tamanho e linhas", () => {
    expect(prepararImportacao("nome,email\nAna,a@a.com").fatal).toMatch(/colunas/);
    expect(prepararImportacao("nome,telefone").fatal).toMatch(/cabeçalho/);
    const grande = "nome,telefone\n" + "Ana Souza,11999990001\n".repeat(2001);
    expect(prepararImportacao(grande).fatal).toMatch(/Máximo de 2000/);
    expect(prepararImportacao("x".repeat(900 * 1024 + 1)).fatal).toMatch(/900 KB/);
  });
});

describe("campanhaSchema", () => {
  const base = { nome: "Teste", tipo: "avulsa", mensagem: "Olá {nome_cliente}!" };
  it("avulsa mínima passa; segmento só leva filtros do tipo", () => {
    const r = campanhaSchema.parse({ ...base, status: "ativo", dias_sem_visita: "90" });
    expect(montarSegmento(r)).toEqual({ status: "ativo" });
    const ret = campanhaSchema.parse({ ...base, tipo: "retorno", dias_sem_visita: "90" });
    expect(montarSegmento(ret)).toEqual({ dias_sem_visita: 90 });
    const an = campanhaSchema.parse({ ...base, tipo: "aniversario", aniversario: "mes" });
    expect(montarSegmento(an)).toEqual({ aniversario: "mes" });
  });
  it("exige os filtros obrigatórios do tipo e recusa variável desconhecida", () => {
    expect(campanhaSchema.safeParse({ ...base, tipo: "retorno" }).success).toBe(false);
    expect(campanhaSchema.safeParse({ ...base, tipo: "aniversario" }).success).toBe(false);
    const r = campanhaSchema.safeParse({ ...base, mensagem: "Sua consulta com {profissional}" });
    expect(r.success).toBe(false);
    expect(campanhaSchema.safeParse({ ...base, agendada_para: "ontem" }).success).toBe(false);
  });
});

describe("textoDaCampanha", () => {
  it("usa o primeiro nome e SEMPRE anexa o rodapé de opt-out", () => {
    const t = textoDaCampanha("Olá {nome_cliente}, temos novidades!", "Maria da Silva");
    expect(t).toBe("Olá Maria, temos novidades!\n\nResponda SAIR para não receber mais mensagens.");
    expect(textoDaCampanha("Oi", "x")).toMatch(/Responda SAIR/);
  });
});

describe("tagSchema", () => {
  it("valida nome, cor e categoria; vazios viram null", () => {
    expect(tagSchema.parse({ nome: " VIP ", cor: "", categoria: "" })).toEqual({ nome: "VIP", cor: null, categoria: null });
    expect(tagSchema.safeParse({ nome: "X", cor: "azul", categoria: "" }).success).toBe(false);
    expect(tagSchema.safeParse({ nome: "", cor: "", categoria: "" }).success).toBe(false);
    expect(tagSchema.safeParse({ nome: "X", cor: "#12ab9F", categoria: "foo" }).success).toBe(false);
  });
});

describe("relatórios: período e taxas", () => {
  it("padrão = últimos 30 dias; inverte datas trocadas; limita a 1 ano; ignora lixo", async () => {
    const { periodoDoRelatorio, taxas, formatarPct } = await import("@/modules/crm/relatorios");
    const p = periodoDoRelatorio(undefined, "2026-12-31", "America/Sao_Paulo");
    expect(p).toEqual({ de: "2026-12-02", ate: "2026-12-31" });
    expect(periodoDoRelatorio("2026-12-31", "2026-12-01", "America/Sao_Paulo")).toEqual({ de: "2026-12-01", ate: "2026-12-31" });
    expect(periodoDoRelatorio("2020-01-01", "2026-12-31", "America/Sao_Paulo").ate).toBe("2021-01-01");
    expect(periodoDoRelatorio("x'; drop", "2026-02-30", "America/Sao_Paulo").ate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(taxas({ total: 10, confirmados: 8, concluidos: 6, faltas: 2, cancelados: 1 })).toEqual({ confirmacao: 80, falta: 25, cancelamento: 10 });
    expect(taxas({ total: 0, confirmados: 0, concluidos: 0, faltas: 0, cancelados: 0 }).confirmacao).toBeNull();
    expect(formatarPct(33.3)).toBe("33,3%");
    expect(formatarPct(null)).toBe("—");
  });
});
