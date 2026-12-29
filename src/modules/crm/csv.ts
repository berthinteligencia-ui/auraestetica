import { normalizarTelefone } from "@/lib/formatos/telefone";

/** Limites da importação: protegem o servidor e a UX (arquivo e linhas). */
// abaixo do limite de 1 MB do corpo das Server Actions do Next (o envelope multipart também conta)
export const LIMITE_BYTES_CSV = 900 * 1024;
export const LIMITE_LINHAS_CSV = 2000;

/**
 * Lê CSV (RFC 4180): aspas, aspas duplicadas, quebras de linha dentro de campo, BOM.
 * O separador (`;` ou `,`) é detectado na primeira linha — o Excel em pt-BR salva com `;`.
 */
export function lerCsv(texto: string): string[][] {
  const t = texto.replace(/^﻿/, "");
  const primeira = t.split(/\r?\n/, 1)[0] ?? "";
  const sep = (primeira.match(/;/g)?.length ?? 0) > (primeira.match(/,/g)?.length ?? 0) ? ";" : ",";
  const linhas: string[][] = [];
  let campo = "";
  let linha: string[] = [];
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (aspas) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          campo += '"';
          i++;
        } else aspas = false;
      } else campo += ch;
    } else if (ch === '"' && campo === "") aspas = true;
    else if (ch === sep) {
      linha.push(campo);
      campo = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      linha.push(campo);
      campo = "";
      if (linha.some((c) => c.trim() !== "")) linhas.push(linha);
      linha = [];
    } else campo += ch;
  }
  linha.push(campo);
  if (linha.some((c) => c.trim() !== "")) linhas.push(linha);
  return linhas;
}

/**
 * Defesa contra injeção de fórmulas em planilhas (CSV injection): células que começam com
 * = + - @ (ou TAB/CR) ganham um apóstrofo e deixam de ser interpretadas como fórmula.
 */
export function celulaSegura(valor: unknown): string {
  const s = valor === null || valor === undefined ? "" : String(valor);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** Gera CSV com `;` e BOM (abre direto no Excel pt-BR), aplicando a defesa em todas as células. */
export function gerarCsv(linhas: unknown[][]): string {
  const esc = (v: unknown) => {
    const s = celulaSegura(v);
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + linhas.map((l) => l.map(esc).join(";")).join("\r\n") + "\r\n";
}

const ALIASES: Record<string, string> = {
  nome: "nome",
  name: "nome",
  telefone: "telefone",
  celular: "telefone",
  whatsapp: "telefone",
  fone: "telefone",
  email: "email",
  "e-mail": "email",
  origem: "origem",
  nascimento: "data_nascimento",
  data_nascimento: "data_nascimento",
  "data de nascimento": "data_nascimento",
};

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export type LinhaImportacao = { linha: number; nome: string; telefone: string; email: string | null; origem: string | null; data_nascimento: string | null };
export type ErroImportacao = { linha: number; motivo: string };
export type PreparoImportacao = { validas: LinhaImportacao[]; erros: ErroImportacao[]; fatal?: string };

function dataIso(v: string): string | null | undefined {
  const s = v.trim();
  if (!s) return null;
  let iso: string | null = null;
  const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (br) iso = `${br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
  else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) iso = s;
  if (!iso) return undefined;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return undefined;
  return iso >= "1900-01-01" && iso <= new Date().toISOString().slice(0, 10) ? iso : undefined;
}

/** Valida o CSV inteiro, sem tocar no banco. Linhas inválidas viram erros por linha (não abortam o resto). */
export function prepararImportacao(texto: string): PreparoImportacao {
  if (texto.length > LIMITE_BYTES_CSV) return { validas: [], erros: [], fatal: "Arquivo grande demais (máximo 900 KB)." };
  const tabela = lerCsv(texto);
  if (tabela.length < 2) return { validas: [], erros: [], fatal: "O arquivo precisa ter o cabeçalho e ao menos uma linha." };
  if (tabela.length - 1 > LIMITE_LINHAS_CSV) return { validas: [], erros: [], fatal: `Máximo de ${LIMITE_LINHAS_CSV} linhas por importação.` };

  const colunas = tabela[0].map((h) => ALIASES[semAcento(h)] ?? null);
  const idx = (nome: string) => colunas.indexOf(nome);
  if (idx("nome") < 0 || idx("telefone") < 0) return { validas: [], erros: [], fatal: "O cabeçalho precisa ter as colunas “nome” e “telefone”." };

  const validas: LinhaImportacao[] = [];
  const erros: ErroImportacao[] = [];
  const vistos = new Set<string>();
  const col = (l: string[], nome: string) => (idx(nome) >= 0 ? (l[idx(nome)] ?? "").trim() : "");

  for (let i = 1; i < tabela.length; i++) {
    const l = tabela[i];
    const n = i + 1; // número da linha no arquivo (cabeçalho = 1)
    const nome = col(l, "nome");
    if (nome.length < 2 || nome.length > 160) {
      erros.push({ linha: n, motivo: "Nome inválido (2 a 160 caracteres)." });
      continue;
    }
    const tel = normalizarTelefone(col(l, "telefone"));
    if (!tel) {
      erros.push({ linha: n, motivo: "Telefone inválido (use DDD + número)." });
      continue;
    }
    if (vistos.has(tel)) {
      erros.push({ linha: n, motivo: "Telefone repetido no arquivo." });
      continue;
    }
    const email = col(l, "email").toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      erros.push({ linha: n, motivo: "E-mail inválido." });
      continue;
    }
    const nasc = dataIso(col(l, "data_nascimento"));
    if (nasc === undefined) {
      erros.push({ linha: n, motivo: "Data de nascimento inválida (use AAAA-MM-DD ou DD/MM/AAAA)." });
      continue;
    }
    vistos.add(tel);
    validas.push({ linha: n, nome, telefone: tel, email: email || null, origem: col(l, "origem").slice(0, 80) || null, data_nascimento: nasc });
  }
  return { validas, erros };
}
